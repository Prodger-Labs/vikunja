import {test, expect} from '../../support/fixtures'
import {createProjects} from '../project/prepareProjects'

// Prodger Tasks: the name and the icons a tab, a home screen or an installed app shows.
const NAME = 'Prodger Tasks'

test.describe('Brand', () => {
	test('the built index.html and manifest carry the name and point at icons that exist', async ({page}) => {
		const html = await (await page.request.get('/')).text()
		expect(html).toContain(`<title>${NAME}</title>`)
		expect(html).not.toMatch(/<title>[^<]*Vikunja/)

		const manifestHref = html.match(/<link rel="manifest" href="([^"]+)"/)?.[1]
		expect(manifestHref, 'index.html links a manifest').toBeTruthy()
		const manifestResponse = await page.request.get(manifestHref!)
		expect(manifestResponse.ok()).toBe(true)
		const manifest = await manifestResponse.json()
		expect(manifest.name).toBe(NAME)
		expect(manifest.short_name).toBe(NAME)
		expect(manifest.icons.length).toBeGreaterThan(0)

		const iconPaths: string[] = [
			...manifest.icons.map((i: {src: string}) => new URL(i.src, new URL(manifestHref!, 'http://x/')).pathname),
			...[...html.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"/g)].map(m => m[1]),
		]
		expect(iconPaths.length).toBeGreaterThanOrEqual(4)
		for (const path of iconPaths) {
			const res = await page.request.get(path)
			expect(res.ok(), `${path} exists`).toBe(true)
			expect(res.headers()['content-type'], `${path} is an image`).toMatch(/^image\//)
		}
	})

	test('the home page and a project page carry the name in the tab title', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/')
		await expect(page).toHaveTitle(`Current Tasks | ${NAME}`)

		await page.goto('/projects/1')
		await expect(page.locator('.project-title')).toContainText('First Project')
		await expect(page).toHaveTitle(`First Project | ${NAME}`)
	})
})

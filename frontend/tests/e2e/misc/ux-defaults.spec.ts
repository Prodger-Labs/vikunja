import {test, expect} from '../../support/fixtures'
import {ProjectFactory} from '../../factories/project'
import {createDefaultViews, createProjects} from '../project/prepareProjects'
import {updateUserSettings} from '../../support/updateUserSettings'
import type {APIRequestContext, Page} from '@playwright/test'

interface ApiTask {
	title: string
	project_id: number
	priority: number
	labels?: {title: string}[]
}

// Inbox is project 1 (where the user is), Home is project 2 (where the title sends the task).
async function seedProjects() {
	await createProjects(1)
	await ProjectFactory.create(1, {id: 2, title: 'Home', owner_id: 1}, false)
	await createDefaultViews(2, 5)
}

async function findTask(apiContext: APIRequestContext, token: string, title: string) {
	const response = await apiContext.get('/api/v2/tasks', {headers: {Authorization: `Bearer ${token}`}})
	expect(response.ok()).toBe(true)
	const body = await response.json()
	const tasks: ApiTask[] = Array.isArray(body) ? body : (body.items ?? body.data ?? [])
	return tasks.find(task => task.title === title)
}

async function addFromProjectPage(page: Page, title: string) {
	await page.goto('/projects/1/1')
	const input = page.locator('.add-task-textarea')
	await expect(input).toBeVisible()
	await input.fill(title)
	await input.press('Enter')
}

test.describe('Overview focus', () => {
	test('Opens the shortcuts dialog with ? and leaves the add box empty', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/')
		const add = page.locator('.add-task-textarea')
		await expect(add).toBeVisible()
		await expect(add).not.toBeFocused()
		await page.keyboard.press('?')
		await expect(page.locator('.keyboard-shortcuts')).toBeVisible()
		await expect(add).toHaveValue('')
	})
})

test.describe('Quick add magic default', () => {
	test('Parses Todoist prefixes for a user who never chose a mode', async ({authenticatedPage: page, apiContext, userToken}) => {
		await seedProjects()
		await addFromProjectPage(page, 'buy milk tomorrow @errand #Home !4')

		await expect.poll(() => findTask(apiContext, userToken, 'buy milk')).toBeTruthy()
		const task = await findTask(apiContext, userToken, 'buy milk')
		expect(task.project_id).toBe(2)
		expect(task.priority).toBe(4)
		expect((task.labels ?? []).map(label => label.title)).toEqual(['errand'])
	})

	test('Keeps an explicitly stored Vikunja mode', async ({authenticatedPage: page, apiContext, userToken}) => {
		await seedProjects()
		await updateUserSettings(apiContext, userToken, {frontend_settings: {quick_add_magic_mode: 'vikunja'}})
		await addFromProjectPage(page, 'buy bread tomorrow *errand +Home !4')

		await expect.poll(() => findTask(apiContext, userToken, 'buy bread')).toBeTruthy()
		const task = await findTask(apiContext, userToken, 'buy bread')
		expect(task.project_id).toBe(2)
		expect(task.priority).toBe(4)
		expect((task.labels ?? []).map(label => label.title)).toEqual(['errand'])
	})
})

test.describe('Add task shortcut', () => {
	test('Creates a task from q without leaving the page', async ({authenticatedPage: page, apiContext, userToken}) => {
		await createProjects(1)
		await page.goto('/projects/1/1')
		await expect(page.locator('.add-task-textarea')).toBeVisible()
		// The list view focuses its add box, which would swallow the key.
		await page.keyboard.press('Escape')
		const url = page.url()

		await page.keyboard.press('q')
		const input = page.locator('.quick-actions .action-input input')
		await expect(input).toBeFocused()
		await expect(input).toHaveValue('')
		await expect(page.locator('.quick-actions .active-cmd')).toBeVisible()
		await input.fill('Task from the shortcut')
		await input.press('Enter')

		await expect(page.locator('.vue-notification.success')).toBeVisible()
		await expect.poll(() => findTask(apiContext, userToken, 'Task from the shortcut')).toBeTruthy()
		expect(page.url()).toBe(url)
		await expect(page.locator('.tasks')).toContainText('Task from the shortcut')
	})

	test('Opens the new task with Ctrl+Enter', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/projects/1/1')
		await expect(page.locator('.add-task-textarea')).toBeVisible()
		await page.keyboard.press('Escape')

		await page.keyboard.press('q')
		const input = page.locator('.quick-actions .action-input input')
		await expect(input).toBeFocused()
		await input.fill('Task to open')
		await input.press('Control+Enter')

		await expect(page).toHaveURL(/\/tasks\/\d+$/)
	})

	test('Ignores q while typing in a field', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/projects/1/1')
		const add = page.locator('.add-task-textarea')
		await add.fill('quick')
		await expect(add).toHaveValue('quick')
		await expect(page.locator('.quick-actions')).toHaveCount(0)
	})

	test('Lists the key in the shortcuts dialog', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/projects/1/1')
		await expect(page.locator('.add-task-textarea')).toBeVisible()
		await page.keyboard.press('Escape')
		await page.keyboard.press('?')
		const help = page.locator('.keyboard-shortcuts')
		await expect(help).toBeVisible()
		await expect(help.locator('dt', {hasText: 'Add a task'})).toBeVisible()
		await expect(help.locator('dt:has-text("Add a task") + dd')).toHaveText(/^\s*q\s*$/i)
	})
})

test.describe('Add to home screen banner', () => {
	test.use({viewport: {width: 390, height: 844}})

	test('Is not rendered on the mobile overview', async ({authenticatedPage: page}) => {
		await createProjects(1)
		await page.goto('/')
		await expect(page.locator('.add-task-textarea')).toBeVisible()
		await expect(page.locator('.add-to-home-screen')).toHaveCount(0)
	})
})

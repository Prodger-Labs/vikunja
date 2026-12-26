import {describe, expect, it} from 'vitest'
import {existsSync, readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'

import {getTextColor} from '@/helpers/color/getTextColor'
import {relativeLuminance} from '@/helpers/color/colorIsDark'

// Reads src/styles/prodger-theme.css and checks it, so no value is written twice. Edit the tokens there.

const read = (path: string) => {
	const file = fileURLToPath(new URL(path, import.meta.url))
	return existsSync(file) ? readFileSync(file, 'utf8') : ''
}
const css = read('./prodger-theme.css').replace(/\/\*[\s\S]*?\*\//g, '')

type Tokens = Record<string, string>

// The declarations of the rule whose selector, at the start of a line and not after a comma, is exactly `selector`
function declarations(selector: string): Tokens {
	const found = new RegExp('(?:^|(?<!,)\\n)\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{').exec(css)
	if (!found) return {}
	const start = found.index
	const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
	const out: Tokens = {}
	for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim()
	return out
}

// Vikunja variables set from the tokens, shared by both modes
const shared = declarations('html:root,\nhtml:root.dark')
const light = {...declarations('html:root'), ...shared}
const dark = {...light, ...declarations('html:root.dark')}
const maps = {light, dark}

function resolve(mode: 'light' | 'dark', name: string): string {
	let value = maps[mode][name]
	for (let i = 0; value !== undefined && i < 10; i++) {
		const ref = value.match(/^var\((--[\w-]+)\)$/)
		if (!ref) return value
		value = maps[mode][ref[1]]
	}
	return value
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
const luminance = (hex: string) => relativeLuminance(...rgb(hex))
const contrast = (a: string, b: string) => {
	const [x, y] = [luminance(a), luminance(b)]
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const colour = (mode: 'light' | 'dark', token: string) => {
	const value = resolve(mode, token)
	expect(value, `${token} in ${mode} mode`).toMatch(/^#[0-9a-f]{6}$/i)
	return value
}
const px = (value: string) => parseFloat(value)

const modes = ['light', 'dark'] as const
const levels = [1, 2, 3, 4, 5]

describe('palette', () => {
	it('defines every token in light and dark', () => {
		for (const mode of modes) {
			for (const token of ['surface', 'card', 'chip', 'chip-strong', 'border', 'text', 'text-muted', 'accent', 'on-accent', 'ring']) {
				colour(mode, `--prodger-${token}`)
			}
			for (const level of levels) colour(mode, `--prodger-priority-${level}`)
		}
	})

	for (const mode of modes) {
		it(`text pairs reach 4.5:1 in ${mode} mode`, () => {
			const c = (t: string) => colour(mode, `--prodger-${t}`)
			const pairs: [string, string][] = [
				['text', 'card'], ['text', 'surface'], ['text', 'chip'],
				['text-muted', 'card'], ['text-muted', 'surface'], ['text-muted', 'chip'],
				['accent', 'card'], ['accent', 'surface'],
				['on-accent', 'accent'],
			]
			for (const [fg, bg] of pairs) {
				expect(contrast(c(fg), c(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
			}
		})

		it(`priority text reaches 4.5:1 and the ring 3:1 in ${mode} mode`, () => {
			const c = (t: string) => colour(mode, `--prodger-${t}`)
			for (const level of levels) {
				const p = c(`priority-${level}`)
				for (const bg of ['card', 'surface', 'chip', 'chip-strong']) {
					expect(contrast(p, c(bg)), `priority ${level} text on ${bg}`).toBeGreaterThanOrEqual(4.5)
				}
				for (const bg of ['card', 'surface']) {
					expect(contrast(p, c(bg)), `priority ${level} ring on ${bg}`).toBeGreaterThanOrEqual(3)
				}
			}
			for (const bg of ['card', 'surface']) {
				expect(contrast(c('ring'), c(bg)), `neutral ring on ${bg}`).toBeGreaterThanOrEqual(3)
			}
		})
	}

	it('the dark priority colours also clear the dark chip that coloured cards keep', () => {
		// KanbanCard.vue hard-codes hsl(215, 27.9%, 16.9%) (#1f2937) as the chip on cards with light text
		for (const level of levels) {
			const p = colour('light', `--prodger-priority-${level}-on-dark`)
			expect(contrast(p, '#1f2937'), `priority ${level}`).toBeGreaterThanOrEqual(4.5)
			expect(contrast(p, colour('dark', '--prodger-chip')), `priority ${level}`).toBeGreaterThanOrEqual(4.5)
		}
	})

	it('sets the Vikunja primary from the accent', () => {
		const hslToHex = (h: number, s: number, l: number) => {
			const k = (n: number) => (n + h / 30) % 12
			const a = s * Math.min(l, 1 - l)
			return [0, 8, 4].map(n => 255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))))
		}
		for (const mode of modes) {
			const [h, s, l] = ['h', 's', 'l'].map(p => px(resolve(mode, `--primary-${p}`)))
			const got = hslToHex(h, s / 100, l / 100)
			const want = rgb(colour(mode, '--prodger-accent'))
			got.forEach((v, i) => expect(Math.abs(v - want[i]), `${mode} channel ${i}`).toBeLessThanOrEqual(1.5))
		}
	})

	it('maps the Vikunja variables onto the tokens in both modes', () => {
		for (const mode of modes) {
			expect(resolve(mode, '--white'), `--white in ${mode} mode`).toBeDefined()
			expect(resolve(mode, '--white')).toBe(resolve(mode, '--prodger-card'))
			expect(resolve(mode, '--site-background')).toBe(resolve(mode, '--prodger-surface'))
			expect(resolve(mode, '--text')).toBe(resolve(mode, '--prodger-text'))
			expect(resolve(mode, '--shadow-xs')).toBe(resolve(mode, '--prodger-shadow-raised'))
			expect(resolve(mode, '--shadow-lg')).toBe(resolve(mode, '--prodger-shadow-popover'))
		}
	})
})

describe('scales', () => {
	it('radius grows from small to large', () => {
		const [sm, md, lg] = ['sm', 'md', 'lg'].map(s => px(resolve('light', `--prodger-radius-${s}`)))
		expect(sm).toBeGreaterThan(0)
		expect(sm).toBeLessThan(md)
		expect(md).toBeLessThan(lg)
	})

	it('spacing is a 4px scale that only grows', () => {
		const steps = [1, 2, 3, 4, 5].map(n => px(resolve('light', `--prodger-space-${n}`)))
		expect(steps[0]).toBe(4)
		steps.forEach((v, i) => {
			expect(v % 4, `step ${i + 1}`).toBe(0)
			if (i) expect(v).toBeGreaterThan(steps[i - 1])
		})
	})

	for (const mode of modes) {
		it(`shadow grows from flat to raised to popover in ${mode} mode`, () => {
			// Reach of a shadow: the largest blur plus vertical offset of its layers
			const reach = (value: string) => value === 'none' ? 0 : Math.max(...value.split(/,(?![^(]*\))/).map(layer => {
				const [, y, blur] = layer.trim().split(/\s+/).map(px)
				return y + blur
			}))
			const [flat, raised, popover] = ['flat', 'raised', 'popover'].map(s => reach(resolve(mode, `--prodger-shadow-${s}`)))
			expect(flat).toBe(0)
			expect(raised).toBeGreaterThan(flat)
			expect(popover).toBeGreaterThan(raised)
		})
	}
})

describe('cards use the tokens', () => {
	const rule = (selector: string) => {
		const start = css.indexOf(selector + ' {')
		return start === -1 ? '' : css.slice(start, css.indexOf('}', start))
	}

	it('list rows take the medium radius and the 4px spacing scale', () => {
		const row = rule('html .task.single-task')
		expect(row).toContain('border-radius: var(--prodger-radius-md)')
		expect(row).toMatch(/padding: var\(--prodger-space-\d\) var\(--prodger-space-\d\)/)
	})

	it('kanban cards take the medium radius, the raised shadow and the palette', () => {
		const card = rule('html .kanban .task')
		expect(card).toContain('border-radius: var(--prodger-radius-md)')
		expect(card).toContain('box-shadow: var(--prodger-shadow-raised)')
		expect(card).toContain('border: 1px solid var(--prodger-border)')
	})

	it('the task detail card takes the medium radius and the raised shadow', () => {
		const sidebar = rule('html .task-view .task-sidebar')
		expect(sidebar).toContain('border-radius: var(--prodger-radius-md)')
		expect(sidebar).toContain('var(--prodger-shadow-raised)')
	})

	it('no radius or shadow outside the token definitions is a literal', () => {
		expect(css.indexOf('html .has-light-text'), 'prodger-theme.css has the card rules').toBeGreaterThan(0)
		const body = css.slice(css.indexOf('html .has-light-text'))
		const literals = [...body.matchAll(/(border-radius|box-shadow):\s*([^;]+);/g)]
			.filter(m => !m[2].includes('var(--prodger-') && m[2] !== '50%' && m[2] !== 'none')
		expect(literals.map(m => m[0])).toEqual([])
	})

	it('the components carry the data-priority hook the rules select on', () => {
		expect(read('../components/tasks/partials/SingleTaskInProject.vue')).toContain(':data-priority=')
		expect(read('../components/tasks/partials/PriorityLabel.vue')).toContain(':data-priority=')
		expect(css).toContain('.single-task[data-priority="5"]')
		expect(css).toContain('.priority-label[data-priority="5"]')
	})
})

describe('label text colour', () => {
	const textFor = (hex: string) => getTextColor(hex)
	const ratio = (bg: string) => contrast(textFor(bg) === '#000' ? '#000000' : '#ffffff', bg)
	const toHex = (n: number) => '#' + n.toString(16).padStart(6, '0')

	it('reaches 4.5:1 on all 4096 12-bit colours', () => {
		for (let r = 0; r < 16; r++) for (let g = 0; g < 16; g++) for (let b = 0; b < 16; b++) {
			const bg = toHex(((r * 17) << 16) | ((g * 17) << 8) | (b * 17))
			expect(ratio(bg), bg).toBeGreaterThanOrEqual(4.5)
		}
	})

	it('reaches 4.5:1 on 5000 seeded random colours and the grey ramp', () => {
		let seed = 20260101
		const next = () => {
			seed = (seed + 0x6D2B79F5) | 0
			let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296
		}
		for (let i = 0; i < 5000; i++) {
			const bg = toHex(Math.floor(next() * 0x1000000))
			expect(ratio(bg), bg).toBeGreaterThanOrEqual(4.5)
		}
		for (let v = 0; v < 256; v++) {
			const bg = toHex((v << 16) | (v << 8) | v)
			expect(ratio(bg), bg).toBeGreaterThanOrEqual(4.5)
		}
	})

	it('reads three-digit hex colours as the API can store them', () => {
		// The API accepts "fff" as a label colour and does not expand it
		for (const short of ['#fff', 'fff', '#ff0', '#0ff', '#eee']) {
			expect(textFor(short), short).toBe('#000')
		}
		for (const short of ['#000', '#00f', '#800', '#123']) {
			expect(textFor(short), short).toBe('#fff')
		}
	})
})

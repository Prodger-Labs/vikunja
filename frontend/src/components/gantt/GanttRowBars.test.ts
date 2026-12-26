import {describe, it, expect} from 'vitest'
import {mount} from '@vue/test-utils'
import {createI18n} from 'vue-i18n'

import GanttRowBars from './GanttRowBars.vue'
import en from '@/i18n/lang/en.json'
import type {GanttBarModel} from '@/composables/useGanttBar'

const i18n = createI18n({legacy: false, locale: 'en', messages: {en}})

function bar(): GanttBarModel {
	return {
		id: 'task-1',
		start: new Date('2026-12-20T00:00:00'),
		end: new Date('2026-12-20T23:59:59'),
		meta: {label: 'A one day task', hasActualDates: true, dateType: 'both'},
	}
}

function mountBars(dayWidthPixels: number) {
	return mount(GanttRowBars, {
		props: {
			bars: [bar()],
			totalWidth: 600,
			dateFromDate: new Date('2026-12-11T00:00:00'),
			dateToDate: new Date('2027-02-19T00:00:00'),
			dayWidthPixels,
			isDragging: false,
			isResizing: false,
			dragState: null,
			focusedRow: null,
			focusedCell: null,
			rowId: 'row-1',
			isParent: false,
			isCollapsed: false,
		},
		global: {plugins: [i18n]},
	})
}

describe('GanttRowBars', () => {
	// The label is clipped to the bar minus 4px. A bar narrower than that gave an SVG rect a negative width,
	// which the browser logs as an error on every render.
	it.each([0, 1, 3])('never gives the label clip a negative width at %ipx a day', dayWidthPixels => {
		const wrapper = mountBars(dayWidthPixels)

		const widths = wrapper.findAll('clipPath rect').map(rect => Number(rect.attributes('width')))

		expect(widths.length).toBeGreaterThan(0)
		for (const width of widths) {
			expect(width).toBeGreaterThanOrEqual(0)
		}
	})
})

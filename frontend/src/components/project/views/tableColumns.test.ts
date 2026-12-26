import {describe, it, expect} from 'vitest'

import {ACTIVE_COLUMNS_DEFAULT, ACTIVE_COLUMNS_STORAGE_NAME} from './tableColumns'

describe('table view default columns', () => {
	it('shows priority, title, labels, done and the due date', () => {
		for (const column of ['priority', 'title', 'labels', 'done', 'dueDate'] as const) {
			expect(ACTIVE_COLUMNS_DEFAULT[column], column).toBe(true)
		}
	})

	it('hides the index and the assignees', () => {
		expect(ACTIVE_COLUMNS_DEFAULT.index).toBe(false)
		expect(ACTIVE_COLUMNS_DEFAULT.assignees).toBe(false)
	})

	// useStorage keeps what a browser already stored, so the new defaults reach a browser that has the
	// old ones only under a new key.
	it('does not read the stored choice of the upstream key', () => {
		expect(ACTIVE_COLUMNS_STORAGE_NAME).not.toBe('tableViewColumns')
	})
})

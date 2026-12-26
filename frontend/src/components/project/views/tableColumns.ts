// The columns the table view shows until someone changes them: what a task is, when it is due and how much it matters.
// The index and the assignees (empty for one person) are off, priority is on.
export const ACTIVE_COLUMNS_DEFAULT = {
	index: false,
	done: true,
	project: false,
	title: true,
	priority: true,
	labels: true,
	assignees: false,
	dueDate: true,
	startDate: false,
	endDate: false,
	percentDone: false,
	created: false,
	updated: false,
	createdBy: false,
	doneAt: false,
	commentCount: false,
}

// useStorage keeps what a browser already stored under a name, defaults or not. A new name lets the new defaults reach
// browsers that only ever held the old ones; a column someone switched on by hand is switched on again by hand.
export const ACTIVE_COLUMNS_STORAGE_NAME = 'prodgerTableViewColumns'

export function setTitle(title : undefined | string) {
	document.title = (typeof title === 'undefined' || title === '')
		? 'Prodger Tasks'
		: `${title} | Prodger Tasks`
}

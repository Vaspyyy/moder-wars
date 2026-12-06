export function setCookie(name, value, days = 365) {
	if (typeof document === "undefined") return;
	const expires = new Date(Date.now() + days * 864e5).toUTCString();
	// biome-ignore lint/suspicious/noDocumentCookie: cookie helper function
	document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/`;
}

export function getCookie(name) {
	if (typeof document === "undefined" || typeof document.cookie !== "string") {
		return "";
	}
	return document.cookie.split("; ").reduce((r, v) => {
		const idx = v.indexOf("=");
		if (idx < 0) return r;
		const key = v.slice(0, idx);
		return key === name ? decodeURIComponent(v.slice(idx + 1)) : r;
	}, "");
}

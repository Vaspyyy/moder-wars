/**
 * Front-page newspaper headlines and telegraph wire items for the war observatory.
 * Major stories get a painted front page; minor ones scroll in as telegraph wires.
 */

export const NEWS_IMAGES = Object.freeze({
	"war-declared": "assets/ui/news/war-declared.webp",
	"capital-fallen": "assets/ui/news/capital-fallen.webp",
	encirclement: "assets/ui/news/encirclement.webp",
	capitulation: "assets/ui/news/capitulation.webp",
	"peace-treaty": "assets/ui/news/peace-treaty.webp",
	"peace-conference": "assets/ui/news/peace-conference.webp",
	intervention: "assets/ui/news/intervention.webp",
	"lend-lease": "assets/ui/news/lend-lease.webp",
});

const MAJOR_MS = 9000;
const WIRE_MS = 5500;
const MAX_WIRES = 3;
const HISTORY_LIMIT = 40;

/**
 * @param {Document} documentRef
 * @param {object} options
 * @param {(major: boolean) => void} [options.playTelegraph]
 * @param {() => string} [options.getDateLabel]
 * @param {() => boolean} [options.shouldPauseOnMajor]
 * @param {() => void} [options.pauseSimulation]
 */
export function createNewspaper(documentRef, options = {}) {
	const stack = documentRef.getElementById("newspaper-stack");
	const majorQueue = [];
	let majorShowing = null;
	const history = [];

	const el = (tag, className, text) => {
		const node = documentRef.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	};

	function dismiss(node, onGone) {
		if (!node || node.dataset.leaving === "1") return;
		node.dataset.leaving = "1";
		node.classList.add("is-leaving");
		setTimeout(() => {
			node.remove();
			onGone?.();
		}, 320);
	}

	function showNextMajor() {
		if (majorShowing || !majorQueue.length || !stack) return;
		const item = majorQueue.shift();
		const card = el("article", "news-card");
		const masthead = el("header", "news-masthead");
		masthead.append(
			el("span", "news-masthead-title", "The War Observer"),
			el("time", "news-masthead-date", item.dateLabel || ""),
		);
		card.append(masthead);
		const src = item.image ? NEWS_IMAGES[item.image] : null;
		if (src) {
			const img = el("img", "news-photo");
			img.alt = "";
			img.decoding = "async";
			img.src = src;
			img.addEventListener("error", () => img.remove(), { once: true });
			card.append(img);
		}
		card.append(el("h2", "news-headline", item.headline));
		if (item.subhead) card.append(el("p", "news-subhead", item.subhead));
		const close = el("button", "news-close", "\u00d7");
		close.type = "button";
		close.title = "Dismiss";
		close.addEventListener("click", () => {
			clearTimeout(timer);
			dismiss(card, finish);
		});
		card.append(close);
		const finish = () => {
			majorShowing = null;
			showNextMajor();
		};
		majorShowing = card;
		stack.prepend(card);
		const timer = setTimeout(() => dismiss(card, finish), MAJOR_MS);
	}

	function showWire(item) {
		if (!stack) return;
		const wire = el("div", "news-wire");
		wire.append(
			el("b", "news-wire-tag", "Telegraph"),
			el("span", "news-wire-text", item.headline),
		);
		stack.append(wire);
		const wires = stack.querySelectorAll(".news-wire");
		if (wires.length > MAX_WIRES) dismiss(wires[0]);
		setTimeout(() => dismiss(wire), WIRE_MS);
	}

	/**
	 * @param {{headline: string, subhead?: string, image?: string, major?: boolean, kind?: string}} item
	 */
	function publish(item) {
		if (!item?.headline) return;
		const entry = {
			...item,
			dateLabel: options.getDateLabel?.() || "",
			at: Date.now(),
		};
		history.unshift(entry);
		if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT;
		options.playTelegraph?.(Boolean(item.major));
		if (item.major) {
			majorQueue.push(entry);
			if (majorQueue.length > 4) majorQueue.splice(0, majorQueue.length - 4);
			showNextMajor();
			if (options.shouldPauseOnMajor?.()) options.pauseSimulation?.();
		} else {
			showWire(entry);
		}
	}

	function clear() {
		majorQueue.length = 0;
		majorShowing = null;
		stack?.replaceChildren();
	}

	return {
		publish,
		clear,
		get history() {
			return history.slice();
		},
	};
}

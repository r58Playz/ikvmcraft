import { css, type FC } from "dreamland/core";

export function Brand(this: FC) {
	return <span class="brand">
		<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 44" fill="none" aria-hidden="true">
			<path d="M20 2 38 12.5V32L20 42 2 32V12.5L20 2Z" fill="#153D2D" />
			<path d="m20 2 18 10.5L20 23 2 12.5 20 2Z" fill="#9BEAB9" />
			<path d="M2 12.5 20 23v19L2 32V12.5Z" fill="#55C984" />
			<path d="m20 23 18-10.5V32L20 42V23Z" fill="#2B8658" />
			<path d="m11 7.2 18 10.6M11 18v19M29 7.2 11 17.8M29 18v19M2 22l18 10 18-10" stroke="#11291C" stroke-opacity=".2" stroke-width="1.5" />
		</svg>
		<span class="wordmark">tcm<span>craft</span><small>MINECRAFT, UNBOUND.</small></span>
	</span>;
}
Brand.style = css`
	:scope { display: inline-flex; align-items: center; gap: 0.7rem; white-space: nowrap; }
	svg { width: 2.1rem; height: 2.35rem; flex: none; }
	.wordmark { font-family: var(--font-display); font-size: 1.5rem; font-weight: 700; letter-spacing: -0.07em; line-height: 1; }
	.wordmark > span { color: var(--accent); }
	small { display: block; color: var(--fg5); font-family: var(--font-body); font-size: 0.5rem; letter-spacing: 0.16em; font-weight: 600; margin-top: 0.5rem; }
`;

export function MicrosoftMark(this: FC) {
	return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true">
		<path d="M1 1h8v8H1zM11 1h8v8h-8zM1 11h8v8H1zM11 11h8v8h-8z" />
	</svg>;
}

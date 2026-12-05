/**
 * @description Renders the time this component last rendered. In an ISR page that is the time the page was
 * (re)generated: tests compare it across requests, the same value means a cached page.
 */
export function RenderedAt({ id, at }: { id: string; at: number }) {
	return (
		<small className="rendered-at" data-rendered-at={at} data-marker={id}>
			rendered {new Date(at).toISOString()}
		</small>
	)
}

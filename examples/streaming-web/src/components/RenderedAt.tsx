/**
 * @description Renders the time this cached component last ran. Tests compare it across requests: the same
 * value means the output came from the cache; a new value means it re-rendered.
 * Only use it inside a `'use cache'` scope (Date.now() is not allowed in prerendered output).
 */
export function RenderedAt({ id, at }: { id: string; at: number }) {
	return (
		<small className="rendered-at" data-rendered-at={at} data-marker={id}>
			rendered {new Date(at).toISOString()}
		</small>
	)
}

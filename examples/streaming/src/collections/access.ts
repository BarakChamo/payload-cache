import type { Access, PayloadRequest } from 'payload'

/** @description Editors sign in to the admin as `users`; viewers are a separate auth collection. */
const isEditor = (req: PayloadRequest) => req.user?.collection === 'users'

export const editorsOnly: Access = ({ req }) => isEditor(req)

/** @description Editors see every row; a viewer sees only rows whose `field` is their own id. */
export const editorsOrOwn =
	(field: string): Access =>
	({ req }) => {
		if (isEditor(req)) {
			return true
		}
		return req.user?.collection === 'viewers' ? { [field]: { equals: req.user.id } } : false
	}

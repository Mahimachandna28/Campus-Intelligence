// One error shape for every endpoint (PRD §12.1), so the web app needs one handler.
export type FieldProblem = { name: string; problem: string }

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: FieldProblem[] = [],
    public extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

export const badRequest = (code: string, message: string, fields: FieldProblem[] = []) => new ApiError(400, code, message, fields)
export const unauthorized = (code = 'UNAUTHENTICATED', message = 'Please sign in.') => new ApiError(401, code, message)
export const forbidden = (message = 'Your role does not allow this action.') => new ApiError(403, 'FORBIDDEN', message)
// Missing and belonging to another organization look identical on purpose.
export const notFound = (message = 'Not found.') => new ApiError(404, 'NOT_FOUND', message)
export const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) => new ApiError(409, code, message, [], extra)
export const unprocessable = (code: string, message: string, fields: FieldProblem[] = []) => new ApiError(422, code, message, fields)

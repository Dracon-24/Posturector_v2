export class SessionRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export class ApiResponseError extends Error {
  constructor(message: string, public readonly status: number,public readonly code?:string) { super(message); }
}

/**
 * Application error carrying an HTTP status. Thrown from services, translated
 * to a JSON response by the app's onError handler (see index.ts).
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code = "error",
  ) {
    super(message);
    this.name = "AppError";
  }

  static badRequest(message: string, code = "bad_request"): AppError {
    return new AppError(400, message, code);
  }

  static notFound(message = "not_found"): AppError {
    return new AppError(404, message, "not_found");
  }

  /** Permission denial: the credential is valid but not allowed to do this. */
  static forbidden(message: string, code = "forbidden"): AppError {
    return new AppError(403, message, code);
  }

  static conflict(message: string, code = "conflict"): AppError {
    return new AppError(409, message, code);
  }
}

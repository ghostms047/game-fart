export class SaveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaveValidationError';
  }
}

export class SaveNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaveNotFoundError';
  }
}

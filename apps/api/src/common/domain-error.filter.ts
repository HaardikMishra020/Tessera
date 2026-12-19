import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { DomainError } from '@tessera/core';
import type { Response } from 'express';

/**
 * Maps DomainError to its HTTP status and a stable JSON body; everything else becomes 500. A
 * `problems` list in the details (the configuration import's per-document problems, Spec 09
 * R9.20) is also served at the top level of the body, where the import's contract puts it.
 */
@Catch()
export class DomainErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof DomainError) {
      const problems = exception.details?.['problems'];
      res.status(exception.status).json({
        error: exception.code,
        message: exception.message,
        ...(Array.isArray(problems) ? { problems } : {}),
        details: exception.details ?? null,
      });
      return;
    }
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      res
        .status(exception.getStatus())
        .json(typeof body === 'string' ? { error: 'http', message: body } : body);
      return;
    }
    console.error('[@tessera/api] unhandled error', exception);
    res.status(500).json({ error: 'internal', message: 'Internal error' });
  }
}

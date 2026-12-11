import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsIn, IsMongoId, IsOptional, IsString } from 'class-validator';
import { ERROR_STATUSES, FRONTEND_KINDS } from '../schemas/error-log.schema';
import type { ErrorStatus, FrontendErrorKind } from '../schemas/error-log.schema';

// What the browser (lib/errorReporting.ts in the frontend) sends. Long values
// are clipped by the service rather than refused, so a huge stack still
// produces a report.
export class ClientErrorReportDto {
  @IsIn(FRONTEND_KINDS)
  kind!: FrontendErrorKind;

  @IsString()
  message!: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  stack?: string;

  @IsOptional()
  @IsString()
  componentStack?: string;

  // Page the error happened on.
  @IsOptional()
  @IsString()
  path?: string;

  // Next.js error digest.
  @IsOptional()
  @IsString()
  digest?: string;

  // NETWORK only: the API call that could not be completed.
  @IsOptional()
  @IsString()
  apiMethod?: string;

  @IsOptional()
  @IsString()
  apiPath?: string;

  // e.g. ECONNABORTED, ERR_NETWORK
  @IsOptional()
  @IsString()
  code?: string;

  // SERVER_RENDER only: the visitor's browser, as the Next.js server saw it.
  @IsOptional()
  @IsString()
  userAgent?: string;
}

export class UpdateErrorStatusDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @IsMongoId({ each: true })
  ids!: string[];

  @IsIn(ERROR_STATUSES)
  status!: ErrorStatus;
}

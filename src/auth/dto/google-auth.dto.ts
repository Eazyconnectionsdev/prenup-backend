import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class GoogleAuthDto {
  // The ID token (JWT) Google Identity Services gave the browser.
  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  credential!: string;

  // "signin" from the login page; "signup" from the register page, where a
  // new account may be created.
  @IsIn(['signin', 'signup'])
  mode!: 'signin' | 'signup';

  // Register page only: the Terms box, required for a new account.
  @IsOptional()
  @IsBoolean()
  acceptedTerms?: boolean;

  @IsOptional()
  @IsBoolean()
  marketingConsent?: boolean;
}

import type { UserResponse } from './user.types';
import type { EstablishmentLocationSource } from '../constants/establishment-location.constants';
import type { EstablishmentType } from '../enums/establishment.enum';
import type { UserRole } from '../enums/user.enum';

export interface LoginRequest {
  email: string;
  password: string;
  rememberMe?: boolean;
  captchaToken?: string;
}

/**
 * The business a merchant sign-up describes. `locationSource` absent is read as
 * `google_places`, which needs `googlePlaceId`; `manual` (a business Google
 * Maps does not list) has none and needs `establishmentType`, the street line in
 * `formattedAddress` and `addressComponents.city`, with the pin inside Tunisia.
 */
export interface BusinessInfo {
  name: string;
  locationSource?: EstablishmentLocationSource | undefined;
  googlePlaceId?: string | undefined;
  latitude: number;
  longitude: number;
  formattedAddress: string;
  addressComponents?:
    | {
        street?: string | undefined;
        city?: string | undefined;
        postalCode?: string | undefined;
        country?: string | undefined;
      }
    | undefined;
  types?: string[] | undefined;
  establishmentType?: EstablishmentType | undefined;
}

export interface RegisterRequest {
  firstName?: string;
  lastName?: string;
  email: string;
  password: string;
  phoneNumber?: string;
  role?: UserRole;
  referralCode?: string;
  businessInfo?: BusinessInfo;
  privacyConsents?: {
    dataProcessingConsent: boolean;
    locationTrackingConsent: boolean;
    communicationConsent: boolean;
    marketingConsent?: boolean;
  };
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
}

/**
 * Login/verify-email response — mirrors backend LoginResponse.
 * `user` uses the same shape as SafeUserResponse.
 */
export interface LoginResponse {
  success: boolean;
  message: string;
  user: UserResponse;
  tokens: AuthTokens;
  requiresMFA?: boolean;
  mfaToken?: string;
}

export interface RegisterResponse {
  success: boolean;
  message: string;
  user: Partial<UserResponse>;
}

export interface MFAVerificationRequest {
  mfaToken: string;
  code: string;
}

export interface ForgotPasswordRequest {
  email: string;
}

export interface ResetPasswordRequest {
  token: string;
  newPassword: string;
}

export interface PasswordResetConfirmRequest {
  email?: string;
  token: string;
  newPassword: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface VerifyEmailRequest {
  /** Optional: backend validates by token alone. Include for extra binding when available. */
  email?: string;
  token: string;
}

export interface EmailVerificationRequest {
  email: string;
}

/** Alias for VerifyEmailRequest — same shape, different naming convention */
export type EmailVerificationConfirmRequest = VerifyEmailRequest;

export interface PhoneVerificationRequest {
  phoneNumber: string;
  method?: 'sms' | 'voice';
}

export interface PhoneVerificationConfirmRequest {
  phoneNumber: string;
  code: string;
}

export interface PhoneVerificationResponse {
  success: boolean;
  message: string;
  attemptsRemaining?: number;
}

export interface RefreshTokenRequest {
  refreshToken: string;
}

export interface PasswordStrengthResponse {
  score: number;
  feedback: string[];
  isStrong: boolean;
}

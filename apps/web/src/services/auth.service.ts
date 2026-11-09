import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';
import type {
  LoginRequest,
  LoginResponse,
  MFAVerificationRequest,
  RegisterRequest,
  RegisterResponse,
  ForgotPasswordRequest,
  ResetPasswordRequest,
  VerifyEmailRequest,
  RefreshTokenRequest,
  PasswordStrengthResponse,
  ApiResponse,
  UserResponse,
} from '@foodwaste/shared';

const AUTH_BASE = '/auth';

type GoogleSignInResponse = ApiSchemas['GoogleSignInResponseDto'];

export const authService = {
  login(data: LoginRequest) {
    return apiClient.post<ApiResponse<LoginResponse>>(`${AUTH_BASE}/login`, data);
  },

  register(data: RegisterRequest) {
    return apiClient.post<ApiResponse<RegisterResponse>>(`${AUTH_BASE}/register`, data);
  },

  verifyEmail(data: VerifyEmailRequest) {
    return apiClient.post<ApiResponse<LoginResponse>>(`${AUTH_BASE}/verify-email`, data);
  },

  resendVerification(email: string) {
    return apiClient.post<ApiResponse<void>>(`${AUTH_BASE}/resend-verification`, { email });
  },

  forgotPassword(data: ForgotPasswordRequest) {
    return apiClient.post<ApiResponse<void>>(`${AUTH_BASE}/forgot-password`, data);
  },

  resetPassword(data: ResetPasswordRequest) {
    return apiClient.post<ApiResponse<void>>(`${AUTH_BASE}/reset-password`, data);
  },

  refresh(data: RefreshTokenRequest) {
    return apiClient.post<ApiResponse<{ tokens: { accessToken: string; refreshToken: string } }>>(
      `${AUTH_BASE}/refresh`,
      data,
    );
  },

  /**
   * A single-use nonce for Sign In With Google. The API also sets it as the
   * HttpOnly `g_nonce` cookie, which the Google routes below compare it with.
   */
  getGoogleNonce() {
    return apiClient.get<BackendEnvelope<ApiSchemas['GoogleNonceResponseDto']>>(
      `${AUTH_BASE}/google/nonce`,
    );
  },

  /**
   * Completes a sign-in that answered with a two-step challenge: checks the
   * code from the authenticator app (or a backup code), and the API then sets
   * the session cookies. The challenge is single-use.
   */
  verifyMfa(data: MFAVerificationRequest) {
    return apiClient.post<ApiResponse<LoginResponse>>(`${AUTH_BASE}/mfa/verify`, data);
  },

  /** Signs in with a Google ID token; the API sets the session cookies. */
  googleSignIn(data: ApiSchemas['GoogleAuthDto']) {
    return apiClient.post<BackendEnvelope<GoogleSignInResponse>>(`${AUTH_BASE}/google`, data);
  },

  /** Creates the merchant and its business in one request, then signs in. */
  googleMerchantSignup(data: ApiSchemas['GoogleMerchantSignupDto']) {
    return apiClient.post<BackendEnvelope<GoogleSignInResponse>>(
      `${AUTH_BASE}/google/merchant-signup`,
      data,
    );
  },

  logout() {
    return apiClient.post<ApiResponse<void>>(`${AUTH_BASE}/logout`);
  },

  getProfile() {
    return apiClient.get<ApiResponse<UserResponse>>(`${AUTH_BASE}/me`);
  },

  getPasswordPolicy() {
    return apiClient.get<
      ApiResponse<{
        minLength: number;
        requireUppercase: boolean;
        requireLowercase: boolean;
        requireNumbers: boolean;
        requireSpecialChars: boolean;
      }>
    >(`${AUTH_BASE}/password-policy`);
  },

  checkPasswordStrength(password: string) {
    return apiClient.post<ApiResponse<PasswordStrengthResponse>>(
      `${AUTH_BASE}/check-password-strength`,
      { password },
    );
  },
};

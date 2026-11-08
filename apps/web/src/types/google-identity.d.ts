/**
 * The part of Google Identity Services (`accounts.google.com/gsi/client`) this
 * app calls. Google publishes no typings; these follow the JS reference:
 * https://developers.google.com/identity/gsi/web/reference/js-reference
 */
export interface GoogleCredentialResponse {
  /** The ID token, a JWT. It expires one hour after issue. */
  credential: string;
}

export interface GoogleIdConfiguration {
  client_id: string;
  callback: (response: GoogleCredentialResponse) => void;
  /** Echoed into the ID token's `nonce` claim; the server checks it once. */
  nonce?: string;
  ux_mode?: 'popup' | 'redirect';
  auto_select?: boolean;
  cancel_on_tap_outside?: boolean;
  use_fedcm_for_button?: boolean;
}

export interface GoogleButtonConfiguration {
  type?: 'standard' | 'icon';
  theme?: 'outline' | 'filled_blue' | 'filled_black';
  size?: 'large' | 'medium' | 'small';
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
  shape?: 'rectangular' | 'pill' | 'circle' | 'square';
  logo_alignment?: 'left' | 'center';
  /** In pixels, at most 400. */
  width?: number;
  locale?: string;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: GoogleIdConfiguration) => void;
          renderButton: (parent: HTMLElement, options: GoogleButtonConfiguration) => void;
          cancel: () => void;
        };
      };
    };
  }
}

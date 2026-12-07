/**
 * The words of every transactional email, per locale.
 *
 * English is the copy that shipped before localisation, unchanged. French and
 * Arabic translate it; they must keep its meaning (expiry times, what happens
 * if the reader ignores the email, who to contact). Change the meaning in all
 * three at once, or not at all.
 *
 * Placeholders: {name}, {url}, {provider}, {email}. `**text**` is bold in the
 * HTML version and plain in the text version.
 */
import type { EmailLocale } from './locale';

/** What one two-step change says: its subject, inbox preview and first paragraph. */
export interface MfaChangeCopy {
  subject: string;
  preview: string;
  body: string;
}

export interface EmailMessages {
  common: {
    /** Used for {name} when the account has no first name. */
    fallbackName: string;
    signOff: string;
    team: string;
    tagline: string;
    fallbackLabel: string;
  };
  verification: {
    subject: string;
    preview: string;
    greeting: string;
    intro: string;
    button: string;
    notice: string;
    ignore: string;
    text: readonly string[];
  };
  welcome: {
    subject: string;
    preview: string;
    greeting: string;
    intro: string;
    listIntro: string;
    items: readonly string[];
    button: string;
    text: readonly string[];
  };
  resetPassword: {
    subject: string;
    preview: string;
    greeting: string;
    intro: string;
    button: string;
    notice: string;
    text: readonly string[];
  };
  googleLinked: {
    subject: string;
    preview: string;
    greeting: string;
    body: string;
    notice: string;
    text: readonly string[];
  };
  /**
   * Two-step verification turned on or off, or new backup codes: sent to the
   * account's owner after the change is saved. Never carries a code, a secret
   * or an IP address. {time} is the change's time in Tunis.
   */
  mfaChanged: {
    enabled: MfaChangeCopy;
    disabled: MfaChangeCopy;
    backupCodes: MfaChangeCopy;
    greeting: string;
    when: string;
    /** Only when two-step was turned on or off: the other sessions were ended. */
    signedOut: string;
    /**
     * "This was not you", for a local account (forgot-password sends it a
     * reset link): reset the password (the button), which signs every
     * device out, then support.
     */
    notice: string;
    button: string;
    /**
     * "This was not you", for a Google, Facebook or Apple account, even one
     * that linked a password (forgot-password sends it no reset link): secure
     * the provider's account, which signs nobody out here, so also sign out
     * the unknown devices or ask support to. No button. Where depends on the
     * role (`mfaRecoveryFor`): `providerNotice` names the app's Security
     * screen only (a consumer has no settings on the website);
     * `providerNoticeWebsite` names the app or the settings on the website
     * (an account with a web dashboard).
     */
    providerNotice: string;
    providerNoticeWebsite: string;
  };
  /**
   * Account notices that read as the two-step one: each is a subject, an
   * inbox preview and a first paragraph, followed by `mfaChanged`'s shared
   * lines (greeting, when, signed out, "was this not you"). Never a code, a
   * secret or an IP address. `reauthLocked`: someone signed in to the account
   * sent ten wrong passwords to a sensitive change within 15 minutes.
   */
  accountNotice: {
    passwordChanged: MfaChangeCopy;
    restored: MfaChangeCopy;
    reauthLocked: MfaChangeCopy;
  };
  /**
   * The account was closed. {time}: when (Tunis time); {date}: the last day
   * support can restore it, after which it is anonymised; {email}: support.
   */
  accountClosed: {
    subject: string;
    preview: string;
    greeting: string;
    body: string;
    restore: string;
    notice: string;
  };
  oauthSignIn: {
    subject: string;
    preview: string;
    greeting: string;
    explanation: string;
    instruction: string;
    button: string;
    notice: string;
    text: readonly string[];
  };
  waitlist: {
    subject: string;
    preview: string;
    greeting: string;
    thanks: string;
    launchFollowUp: string;
    listIntro: string;
    items: readonly string[];
    registered: string;
    text: readonly string[];
  };
}

const en: EmailMessages = {
  common: {
    fallbackName: 'there',
    signOff: 'Best regards,',
    team: 'The Too Fresh To Waste Team',
    tagline: "Together, we're making a difference in reducing food waste!",
    fallbackLabel: '**Trouble clicking the button?** Copy and paste this link into your browser:',
  },
  verification: {
    subject: 'Verify your Too Fresh To Waste account',
    preview: 'Verify your Too Fresh To Waste account, {name}',
    greeting: 'Hi {name}! 👋',
    intro:
      "Welcome to Too Fresh To Waste! You're one step away from joining our mission to reduce food waste. Please verify your email address to activate your account.",
    button: '✅ Verify Email Address',
    notice:
      '⏰ **Important:** This verification link will expire in **24 hours** for security reasons.',
    ignore: "If you didn't create an account with us, you can safely ignore this email.",
    text: [
      'Hello {name},',
      '',
      'Welcome to Too Fresh To Waste! Please verify your email address by visiting:',
      '{url}',
      '',
      'This link expires in 24 hours.',
      '',
      "If you didn't create an account, please ignore this email.",
      '',
      'Best regards,',
      'The Too Fresh To Waste Team',
    ],
  },
  welcome: {
    subject: 'Welcome to Too Fresh To Waste — Account Verified!',
    preview: 'Welcome to Too Fresh To Waste, {name}!',
    greeting: 'Welcome, {name}! 🎉',
    intro: 'Your Too Fresh To Waste account has been successfully verified and is ready to use.',
    listIntro: "Here's what you can do now:",
    items: [
      '🥘 Browse surplus food offers from local restaurants and bakeries',
      '💰 Purchase quality meals at up to 70% off regular prices',
      '🌍 Help reduce food waste in your community',
      '⭐ Rate and review your favourite merchants',
    ],
    button: '🚀 Start Exploring',
    text: [
      'Hello {name},',
      '',
      'Welcome to Too Fresh To Waste! Your account has been successfully verified.',
      '',
      'You can now:',
      '- Browse surplus food offers from local businesses',
      '- Purchase quality meals at reduced prices',
      '- Help reduce food waste in your community',
      '',
      'Start exploring: {url}',
      '',
      'Best regards,',
      'The Too Fresh To Waste Team',
    ],
  },
  resetPassword: {
    subject: 'Reset your Too Fresh To Waste password',
    preview: 'Reset your Too Fresh To Waste password, {name}',
    greeting: 'Hello {name},',
    intro:
      'We received a request to reset the password for your Too Fresh To Waste account. Click the button below to create a new password.',
    button: '🔑 Reset Password',
    notice:
      "⏰ **Security Notice:** This link will expire in **1 hour**. If you didn't request a password reset, you can safely ignore this email — your password will remain unchanged.",
    text: [
      'Hello {name},',
      '',
      'You requested a password reset for your Too Fresh To Waste account.',
      'Click the link below (or paste it into your browser) to create a new password:',
      '{url}',
      '',
      'This link expires in 1 hour.',
      '',
      "If you didn't request this, please ignore this email.",
      '',
      'Best regards,',
      'The Too Fresh To Waste Team',
    ],
  },
  googleLinked: {
    subject: 'Google Sign-In linked to your Too Fresh To Waste account',
    preview: 'Google Sign-In linked to your Too Fresh To Waste account',
    greeting: 'Hi {name},',
    body: 'Your Too Fresh To Waste account has been linked to Google Sign-In. You can now sign in quickly using your Google account.',
    notice: 'If you did not initiate this, please contact our support team immediately.',
    text: [
      'Hi {name},',
      '',
      'Your Too Fresh To Waste account has been linked to Google Sign-In.',
      'You can now sign in quickly using your Google account.',
      '',
      'If you did not initiate this, please contact support immediately.',
      '',
      'Best regards,',
      'The Too Fresh To Waste Team',
    ],
  },
  mfaChanged: {
    enabled: {
      subject: 'Two-step verification is on for your Too Fresh To Waste account',
      preview: 'Two-step verification was turned on for your account',
      body: 'Two-step verification was turned on for your account. From now on, signing in asks for a code from your authenticator app or one of your backup codes.',
    },
    disabled: {
      subject: 'Two-step verification is off for your Too Fresh To Waste account',
      preview: 'Two-step verification was turned off for your account',
      body: 'Two-step verification was turned off for your account. Signing in no longer asks for a code.',
    },
    backupCodes: {
      subject: 'New backup codes for your Too Fresh To Waste account',
      preview: 'New two-step verification backup codes were made for your account',
      body: 'New two-step verification backup codes were made for your account. The previous codes no longer work.',
    },
    greeting: 'Hi {name},',
    when: 'This happened on {time} (Tunis time).',
    signedOut: 'For your security, every other device signed in to your account was signed out.',
    notice: '**Was this not you?** Reset your password now, then contact us at {email}.',
    button: 'Reset my password',
    providerNotice:
      '**Was this not you?** Secure your {provider} account now: change its password and check the devices signed in to it. That signs no one out here: sign out the devices you do not recognise on the Security screen in our app, or contact us at {email} and we will.',
    providerNoticeWebsite:
      '**Was this not you?** Secure your {provider} account now: change its password and check the devices signed in to it. That signs no one out here: sign out the devices you do not recognise on the Security screen in our app or in your settings on our website, or contact us at {email} and we will.',
  },
  accountNotice: {
    passwordChanged: {
      subject: 'Your Too Fresh To Waste password was changed',
      preview: 'The password of your account was changed',
      body: 'The password of your Too Fresh To Waste account was changed.',
    },
    restored: {
      subject: 'Your Too Fresh To Waste account is open again',
      preview: 'Your account was restored',
      body: 'Your Too Fresh To Waste account was restored. You can sign in to it again.',
    },
    reauthLocked: {
      subject: 'Too many wrong passwords on your Too Fresh To Waste account',
      preview: 'Someone signed in to your account typed a wrong password 10 times',
      body: 'Someone signed in to your account typed a wrong password 10 times in 15 minutes while confirming a sensitive change (closing the account, signing devices out or turning on two-step verification). For your safety, those changes are paused for 15 minutes.',
    },
  },
  accountClosed: {
    subject: 'Your Too Fresh To Waste account was closed',
    preview: 'Your account was closed. It can still be restored until {date}',
    greeting: 'Hi {name},',
    body: 'Your Too Fresh To Waste account was closed on {time} (Tunis time). You can no longer sign in to it.',
    restore:
      '**Changed your mind?** Write to us at {email} before the end of {date} and we will restore your account. After that day, your personal details are erased for good.',
    notice: '**Was this not you?** Write to us at {email} straight away.',
  },
  oauthSignIn: {
    subject: 'Sign in to Too Fresh To Waste with {provider}',
    preview: 'Sign in to Too Fresh To Waste with {provider}',
    greeting: 'Hi {name},',
    explanation:
      'We received a password reset request for your Too Fresh To Waste account. However, your account was created using **{provider} Sign-In** — no password is associated with it.',
    instruction: 'To access your account, simply sign in with {provider} using the button below.',
    button: 'Sign in with {provider}',
    notice:
      'If you did not request this, no action is needed — your account is safe and no changes were made.',
    text: [
      'Hi {name},',
      '',
      'We received a password reset request for your Too Fresh To Waste account.',
      'However, your account was created using {provider} Sign-In — no password is associated with it.',
      '',
      'To access your account, sign in with {provider} at: {url}',
      '',
      'If you did not request this, no action is needed — your account is safe.',
      '',
      'Best regards,',
      'The Too Fresh To Waste Team',
    ],
  },
  waitlist: {
    subject: "You're on the launch list! 🚀 Too Fresh To Waste",
    preview: "You're on the Too Fresh To Waste launch list! 🚀",
    greeting: "You're on the list! 🚀",
    thanks:
      "Thank you for signing up — we've saved your spot on the Too Fresh To Waste launch list.",
    launchFollowUp: "You'll receive an email the moment the app is live and ready to download.",
    listIntro: "Here's what's waiting for you:",
    items: [
      '🛍️ Surprise bags from restaurants & bakeries near you — up to 70% off',
      '📍 Discover local businesses reducing food waste every day',
      '🌱 Earn points, win prizes, and help the planet — all with one app',
    ],
    registered: 'Registered email: {email}',
    text: [
      "You're on the list! 🚀",
      '',
      'Thank you for signing up for the Too Fresh To Waste launch list.',
      '',
      "You'll receive an email the moment the app is live.",
      '',
      'The Too Fresh To Waste Team',
    ],
  },
};

const fr: EmailMessages = {
  common: {
    fallbackName: 'à vous',
    signOff: 'Bien cordialement,',
    team: "L'équipe Too Fresh To Waste",
    tagline: 'Ensemble, nous faisons reculer le gaspillage alimentaire !',
    fallbackLabel:
      '**Le bouton ne fonctionne pas ?** Copiez ce lien et collez-le dans votre navigateur :',
  },
  verification: {
    subject: 'Vérifiez votre compte Too Fresh To Waste',
    preview: 'Vérifiez votre compte Too Fresh To Waste, {name}',
    greeting: 'Bonjour {name} ! 👋',
    intro:
      'Bienvenue sur Too Fresh To Waste ! Vous êtes à un pas de rejoindre notre mission contre le gaspillage alimentaire. Veuillez vérifier votre adresse e-mail pour activer votre compte.',
    button: "✅ Vérifier l'adresse e-mail",
    notice:
      '⏰ **Important :** pour des raisons de sécurité, ce lien de vérification expire dans **24 heures**.',
    ignore:
      "Si vous n'avez pas créé de compte chez nous, vous pouvez ignorer cet e-mail en toute sécurité.",
    text: [
      'Bonjour {name},',
      '',
      'Bienvenue sur Too Fresh To Waste ! Veuillez vérifier votre adresse e-mail en ouvrant :',
      '{url}',
      '',
      'Ce lien expire dans 24 heures.',
      '',
      "Si vous n'avez pas créé de compte, ignorez cet e-mail.",
      '',
      'Bien cordialement,',
      "L'équipe Too Fresh To Waste",
    ],
  },
  welcome: {
    subject: 'Bienvenue sur Too Fresh To Waste - Compte vérifié !',
    preview: 'Bienvenue sur Too Fresh To Waste, {name} !',
    greeting: 'Bienvenue, {name} ! 🎉',
    intro: 'Votre compte Too Fresh To Waste a bien été vérifié et il est prêt à être utilisé.',
    listIntro: 'Voici ce que vous pouvez faire dès maintenant :',
    items: [
      '🥘 Parcourir les offres d’invendus des restaurants et boulangeries près de chez vous',
      '💰 Acheter des repas de qualité jusqu’à 70 % moins cher que le prix habituel',
      '🌍 Contribuer à réduire le gaspillage alimentaire autour de vous',
      '⭐ Noter et commenter vos commerçants préférés',
    ],
    button: '🚀 Commencer',
    text: [
      'Bonjour {name},',
      '',
      'Bienvenue sur Too Fresh To Waste ! Votre compte a bien été vérifié.',
      '',
      'Vous pouvez désormais :',
      '- Parcourir les offres d’invendus des commerces près de chez vous',
      '- Acheter des repas de qualité à prix réduit',
      '- Contribuer à réduire le gaspillage alimentaire autour de vous',
      '',
      'Commencez ici : {url}',
      '',
      'Bien cordialement,',
      "L'équipe Too Fresh To Waste",
    ],
  },
  resetPassword: {
    subject: 'Réinitialisez votre mot de passe Too Fresh To Waste',
    preview: 'Réinitialisez votre mot de passe Too Fresh To Waste, {name}',
    greeting: 'Bonjour {name},',
    intro:
      'Nous avons reçu une demande de réinitialisation du mot de passe de votre compte Too Fresh To Waste. Cliquez sur le bouton ci-dessous pour créer un nouveau mot de passe.',
    button: '🔑 Réinitialiser le mot de passe',
    notice:
      "⏰ **Avis de sécurité :** ce lien expire dans **1 heure**. Si vous n'avez pas demandé de réinitialisation, vous pouvez ignorer cet e-mail : votre mot de passe restera inchangé.",
    text: [
      'Bonjour {name},',
      '',
      'Vous avez demandé la réinitialisation du mot de passe de votre compte Too Fresh To Waste.',
      'Ouvrez le lien ci-dessous (ou collez-le dans votre navigateur) pour créer un nouveau mot de passe :',
      '{url}',
      '',
      'Ce lien expire dans 1 heure.',
      '',
      "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.",
      '',
      'Bien cordialement,',
      "L'équipe Too Fresh To Waste",
    ],
  },
  googleLinked: {
    subject: 'Connexion Google associée à votre compte Too Fresh To Waste',
    preview: 'Connexion Google associée à votre compte Too Fresh To Waste',
    greeting: 'Bonjour {name},',
    body: 'Votre compte Too Fresh To Waste est désormais associé à la connexion Google. Vous pouvez maintenant vous connecter rapidement avec votre compte Google.',
    notice:
      "Si vous n'êtes pas à l'origine de cette action, contactez immédiatement notre équipe d'assistance.",
    text: [
      'Bonjour {name},',
      '',
      'Votre compte Too Fresh To Waste est désormais associé à la connexion Google.',
      'Vous pouvez maintenant vous connecter rapidement avec votre compte Google.',
      '',
      "Si vous n'êtes pas à l'origine de cette action, contactez immédiatement l'assistance.",
      '',
      'Bien cordialement,',
      "L'équipe Too Fresh To Waste",
    ],
  },
  mfaChanged: {
    enabled: {
      subject: 'La validation en deux étapes est activée sur votre compte Too Fresh To Waste',
      preview: 'La validation en deux étapes a été activée sur votre compte',
      body: "La validation en deux étapes a été activée sur votre compte. Désormais, la connexion demande un code de votre application d'authentification ou l'un de vos codes de secours.",
    },
    disabled: {
      subject: 'La validation en deux étapes est désactivée sur votre compte Too Fresh To Waste',
      preview: 'La validation en deux étapes a été désactivée sur votre compte',
      body: 'La validation en deux étapes a été désactivée sur votre compte. La connexion ne demande plus de code.',
    },
    backupCodes: {
      subject: 'Nouveaux codes de secours pour votre compte Too Fresh To Waste',
      preview: 'De nouveaux codes de secours ont été créés pour votre compte',
      body: 'De nouveaux codes de secours de la validation en deux étapes ont été créés pour votre compte. Les anciens codes ne fonctionnent plus.',
    },
    greeting: 'Bonjour {name},',
    when: "Cela s'est produit le {time} (heure de Tunis).",
    signedOut:
      'Par sécurité, tous les autres appareils connectés à votre compte ont été déconnectés.',
    notice:
      "**Ce n'était pas vous ?** Réinitialisez votre mot de passe dès maintenant, puis contactez-nous à {email}.",
    button: 'Réinitialiser mon mot de passe',
    providerNotice:
      "**Ce n'était pas vous ?** Sécurisez dès maintenant votre compte {provider} : changez son mot de passe et vérifiez les appareils qui y sont connectés. Cela ne déconnecte personne ici : déconnectez les appareils que vous ne reconnaissez pas depuis l'écran Sécurité de notre application, ou écrivez-nous à {email} et nous le ferons.",
    providerNoticeWebsite:
      "**Ce n'était pas vous ?** Sécurisez dès maintenant votre compte {provider} : changez son mot de passe et vérifiez les appareils qui y sont connectés. Cela ne déconnecte personne ici : déconnectez les appareils que vous ne reconnaissez pas depuis l'écran Sécurité de notre application ou depuis vos paramètres sur notre site, ou écrivez-nous à {email} et nous le ferons.",
  },
  accountNotice: {
    passwordChanged: {
      subject: 'Le mot de passe de votre compte Too Fresh To Waste a été modifié',
      preview: 'Le mot de passe de votre compte a été modifié',
      body: 'Le mot de passe de votre compte Too Fresh To Waste a été modifié.',
    },
    restored: {
      subject: 'Votre compte Too Fresh To Waste est de nouveau ouvert',
      preview: 'Votre compte a été restauré',
      body: 'Votre compte Too Fresh To Waste a été restauré. Vous pouvez de nouveau vous y connecter.',
    },
    reauthLocked: {
      subject: 'Trop de mots de passe incorrects sur votre compte Too Fresh To Waste',
      preview: 'Une personne connectée à votre compte a saisi un mauvais mot de passe 10 fois',
      body: "Une personne connectée à votre compte a saisi un mauvais mot de passe 10 fois en 15 minutes en confirmant une modification sensible (fermeture du compte, déconnexion d'appareils ou activation de la validation en deux étapes). Par sécurité, ces modifications sont suspendues pendant 15 minutes.",
    },
  },
  accountClosed: {
    subject: 'Votre compte Too Fresh To Waste a été fermé',
    preview: "Votre compte a été fermé. Il peut encore être restauré jusqu'au {date}",
    greeting: 'Bonjour {name},',
    body: 'Votre compte Too Fresh To Waste a été fermé le {time} (heure de Tunis). Vous ne pouvez plus vous y connecter.',
    restore:
      "**Vous avez changé d'avis ?** Écrivez-nous à {email} avant la fin du {date} et nous restaurerons votre compte. Après ce jour, vos données personnelles sont effacées définitivement.",
    notice: "**Ce n'était pas vous ?** Écrivez-nous immédiatement à {email}.",
  },
  oauthSignIn: {
    subject: 'Connectez-vous à Too Fresh To Waste avec {provider}',
    preview: 'Connectez-vous à Too Fresh To Waste avec {provider}',
    greeting: 'Bonjour {name},',
    explanation:
      'Nous avons reçu une demande de réinitialisation du mot de passe de votre compte Too Fresh To Waste. Or, votre compte a été créé avec la **connexion {provider}** : aucun mot de passe ne lui est associé.',
    instruction:
      'Pour accéder à votre compte, connectez-vous simplement avec {provider} grâce au bouton ci-dessous.',
    button: 'Se connecter avec {provider}',
    notice:
      "Si vous n'êtes pas à l'origine de cette demande, aucune action n'est nécessaire : votre compte est en sécurité et rien n'a été modifié.",
    text: [
      'Bonjour {name},',
      '',
      'Nous avons reçu une demande de réinitialisation du mot de passe de votre compte Too Fresh To Waste.',
      'Or, votre compte a été créé avec la connexion {provider} : aucun mot de passe ne lui est associé.',
      '',
      'Pour accéder à votre compte, connectez-vous avec {provider} ici : {url}',
      '',
      "Si vous n'êtes pas à l'origine de cette demande, aucune action n'est nécessaire : votre compte est en sécurité.",
      '',
      'Bien cordialement,',
      "L'équipe Too Fresh To Waste",
    ],
  },
  waitlist: {
    subject: 'Vous êtes sur la liste de lancement ! 🚀 Too Fresh To Waste',
    preview: 'Vous êtes sur la liste de lancement de Too Fresh To Waste ! 🚀',
    greeting: 'Vous êtes sur la liste ! 🚀',
    thanks:
      'Merci pour votre inscription : votre place est réservée sur la liste de lancement de Too Fresh To Waste.',
    launchFollowUp:
      "Vous recevrez un e-mail dès que l'application sera disponible au téléchargement.",
    listIntro: 'Voici ce qui vous attend :',
    items: [
      '🛍️ Des paniers surprise des restaurants et boulangeries près de chez vous, jusqu’à 70 % moins cher',
      '📍 Découvrez les commerces de votre quartier qui luttent chaque jour contre le gaspillage',
      '🌱 Gagnez des points et des cadeaux tout en aidant la planète, le tout dans une seule application',
    ],
    registered: 'Adresse e-mail inscrite : {email}',
    text: [
      'Vous êtes sur la liste ! 🚀',
      '',
      'Merci pour votre inscription sur la liste de lancement de Too Fresh To Waste.',
      '',
      "Vous recevrez un e-mail dès que l'application sera disponible.",
      '',
      "L'équipe Too Fresh To Waste",
    ],
  },
};

const ar: EmailMessages = {
  common: {
    fallbackName: 'عزيزي المستخدم',
    signOff: 'مع أطيب التحيات،',
    team: 'فريق Too Fresh To Waste',
    tagline: 'معًا نُحدث فرقًا في الحدّ من هدر الطعام!',
    fallbackLabel: '**هل يتعذّر عليك الضغط على الزر؟** انسخ هذا الرابط والصقه في متصفحك:',
  },
  verification: {
    subject: 'أكّد حسابك على Too Fresh To Waste',
    preview: 'أكّد حسابك على Too Fresh To Waste يا {name}',
    greeting: 'مرحبًا {name}! 👋',
    intro:
      'أهلًا بك في Too Fresh To Waste! أنت على بُعد خطوة واحدة من الانضمام إلى مهمتنا للحدّ من هدر الطعام. يُرجى تأكيد بريدك الإلكتروني لتفعيل حسابك.',
    button: '✅ تأكيد البريد الإلكتروني',
    notice: '⏰ **مهم:** لدواعٍ أمنية، تنتهي صلاحية رابط التأكيد هذا خلال **24 ساعة**.',
    ignore: 'إذا لم تُنشئ حسابًا لدينا، يمكنك تجاهل هذه الرسالة بأمان.',
    text: [
      'مرحبًا {name}،',
      '',
      'أهلًا بك في Too Fresh To Waste! يُرجى تأكيد بريدك الإلكتروني عبر فتح الرابط التالي:',
      '{url}',
      '',
      'تنتهي صلاحية هذا الرابط خلال 24 ساعة.',
      '',
      'إذا لم تُنشئ حسابًا، يُرجى تجاهل هذه الرسالة.',
      '',
      'مع أطيب التحيات،',
      'فريق Too Fresh To Waste',
    ],
  },
  welcome: {
    subject: 'أهلًا بك في Too Fresh To Waste - تمّ تأكيد حسابك!',
    preview: 'أهلًا بك في Too Fresh To Waste يا {name}!',
    greeting: 'أهلًا بك يا {name}! 🎉',
    intro: 'تمّ تأكيد حسابك على Too Fresh To Waste بنجاح وهو جاهز للاستخدام.',
    listIntro: 'إليك ما يمكنك فعله الآن:',
    items: [
      '🥘 تصفّح عروض الطعام الفائض من المطاعم والمخابز القريبة منك',
      '💰 اشترِ وجبات عالية الجودة بخصم يصل إلى 70% من السعر المعتاد',
      '🌍 ساهم في الحدّ من هدر الطعام في محيطك',
      '⭐ قيّم تجّارك المفضّلين وشارك رأيك فيهم',
    ],
    button: '🚀 ابدأ الاستكشاف',
    text: [
      'مرحبًا {name}،',
      '',
      'أهلًا بك في Too Fresh To Waste! تمّ تأكيد حسابك بنجاح.',
      '',
      'يمكنك الآن:',
      '- تصفّح عروض الطعام الفائض من المحلات القريبة منك',
      '- شراء وجبات عالية الجودة بأسعار مخفّضة',
      '- المساهمة في الحدّ من هدر الطعام في محيطك',
      '',
      'ابدأ الاستكشاف: {url}',
      '',
      'مع أطيب التحيات،',
      'فريق Too Fresh To Waste',
    ],
  },
  resetPassword: {
    subject: 'إعادة تعيين كلمة مرور Too Fresh To Waste',
    preview: 'إعادة تعيين كلمة مرور Too Fresh To Waste يا {name}',
    greeting: 'مرحبًا {name}،',
    intro:
      'تلقّينا طلبًا لإعادة تعيين كلمة مرور حسابك على Too Fresh To Waste. اضغط على الزر أدناه لإنشاء كلمة مرور جديدة.',
    button: '🔑 إعادة تعيين كلمة المرور',
    notice:
      '⏰ **تنبيه أمني:** تنتهي صلاحية هذا الرابط خلال **ساعة واحدة**. إذا لم تطلب إعادة تعيين كلمة المرور، يمكنك تجاهل هذه الرسالة بأمان، وستبقى كلمة مرورك كما هي.',
    text: [
      'مرحبًا {name}،',
      '',
      'طلبتَ إعادة تعيين كلمة مرور حسابك على Too Fresh To Waste.',
      'افتح الرابط أدناه (أو الصقه في متصفحك) لإنشاء كلمة مرور جديدة:',
      '{url}',
      '',
      'تنتهي صلاحية هذا الرابط خلال ساعة واحدة.',
      '',
      'إذا لم تطلب ذلك، يُرجى تجاهل هذه الرسالة.',
      '',
      'مع أطيب التحيات،',
      'فريق Too Fresh To Waste',
    ],
  },
  googleLinked: {
    subject: 'تمّ ربط تسجيل الدخول عبر Google بحسابك على Too Fresh To Waste',
    preview: 'تمّ ربط تسجيل الدخول عبر Google بحسابك على Too Fresh To Waste',
    greeting: 'مرحبًا {name}،',
    body: 'تمّ ربط حسابك على Too Fresh To Waste بتسجيل الدخول عبر Google. يمكنك الآن تسجيل الدخول بسرعة باستخدام حساب Google الخاص بك.',
    notice: 'إذا لم تقم بهذا الإجراء، يُرجى التواصل مع فريق الدعم لدينا فورًا.',
    text: [
      'مرحبًا {name}،',
      '',
      'تمّ ربط حسابك على Too Fresh To Waste بتسجيل الدخول عبر Google.',
      'يمكنك الآن تسجيل الدخول بسرعة باستخدام حساب Google الخاص بك.',
      '',
      'إذا لم تقم بهذا الإجراء، يُرجى التواصل مع الدعم فورًا.',
      '',
      'مع أطيب التحيات،',
      'فريق Too Fresh To Waste',
    ],
  },
  mfaChanged: {
    enabled: {
      subject: 'تمّ تفعيل التحقق بخطوتين في حسابك على Too Fresh To Waste',
      preview: 'تمّ تفعيل التحقق بخطوتين في حسابك',
      body: 'تمّ تفعيل التحقق بخطوتين في حسابك. من الآن فصاعدًا، يُطلب عند تسجيل الدخول رمز من تطبيق المصادقة أو أحد رموزك الاحتياطية.',
    },
    disabled: {
      subject: 'تمّ إيقاف التحقق بخطوتين في حسابك على Too Fresh To Waste',
      preview: 'تمّ إيقاف التحقق بخطوتين في حسابك',
      body: 'تمّ إيقاف التحقق بخطوتين في حسابك. لم يعد تسجيل الدخول يطلب أي رمز.',
    },
    backupCodes: {
      subject: 'رموز احتياطية جديدة لحسابك على Too Fresh To Waste',
      preview: 'تمّ إنشاء رموز احتياطية جديدة للتحقق بخطوتين في حسابك',
      body: 'تمّ إنشاء رموز احتياطية جديدة للتحقق بخطوتين في حسابك. لم تعد الرموز السابقة تعمل.',
    },
    greeting: 'مرحبًا {name}،',
    when: 'حدث ذلك في {time} (بتوقيت تونس).',
    signedOut: 'من أجل أمانك، تمّ تسجيل الخروج من كل الأجهزة الأخرى المتصلة بحسابك.',
    notice: '**لست أنت من قام بذلك؟** أعد تعيين كلمة المرور الآن، ثم تواصل معنا على {email}.',
    button: 'إعادة تعيين كلمة المرور',
    providerNotice:
      '**لست أنت من قام بذلك؟** أمّن حسابك على {provider} الآن: غيّر كلمة مروره وتحقّق من الأجهزة المتصلة به. هذا لا يُخرج أحدًا من حسابك لدينا: سجّل خروج الأجهزة التي لا تعرفها من شاشة «الأمان» في تطبيقنا، أو راسلنا على {email} وسنقوم بذلك.',
    providerNoticeWebsite:
      '**لست أنت من قام بذلك؟** أمّن حسابك على {provider} الآن: غيّر كلمة مروره وتحقّق من الأجهزة المتصلة به. هذا لا يُخرج أحدًا من حسابك لدينا: سجّل خروج الأجهزة التي لا تعرفها من شاشة «الأمان» في تطبيقنا أو من إعداداتك على موقعنا، أو راسلنا على {email} وسنقوم بذلك.',
  },
  accountNotice: {
    passwordChanged: {
      subject: 'تمّ تغيير كلمة مرور حسابك على Too Fresh To Waste',
      preview: 'تمّ تغيير كلمة مرور حسابك',
      body: 'تمّ تغيير كلمة مرور حسابك على Too Fresh To Waste.',
    },
    restored: {
      subject: 'أُعيد فتح حسابك على Too Fresh To Waste',
      preview: 'تمّت استعادة حسابك',
      body: 'تمّت استعادة حسابك على Too Fresh To Waste. يمكنك تسجيل الدخول إليه من جديد.',
    },
    reauthLocked: {
      subject: 'كلمات مرور خاطئة كثيرة على حسابك في Too Fresh To Waste',
      preview: 'أدخل شخص متصل بحسابك كلمة مرور خاطئة 10 مرات',
      body: 'أدخل شخص متصل بحسابك كلمة مرور خاطئة 10 مرات خلال 15 دقيقة أثناء تأكيد تغيير حسّاس (إغلاق الحساب أو تسجيل خروج الأجهزة أو تفعيل التحقق بخطوتين). من أجل أمانك، أُوقفت هذه التغييرات لمدة 15 دقيقة.',
    },
  },
  accountClosed: {
    subject: 'تمّ إغلاق حسابك على Too Fresh To Waste',
    preview: 'تمّ إغلاق حسابك. لا يزال بالإمكان استعادته حتى {date}',
    greeting: 'مرحبًا {name}،',
    body: 'تمّ إغلاق حسابك على Too Fresh To Waste في {time} (بتوقيت تونس). لم يعد بإمكانك تسجيل الدخول إليه.',
    restore:
      '**غيّرت رأيك؟** راسلنا على {email} قبل نهاية يوم {date} وسنستعيد حسابك. بعد هذا اليوم تُحذف بياناتك الشخصية نهائيًا.',
    notice: '**لست أنت من قام بذلك؟** راسلنا فورًا على {email}.',
  },
  oauthSignIn: {
    subject: 'سجّل الدخول إلى Too Fresh To Waste عبر {provider}',
    preview: 'سجّل الدخول إلى Too Fresh To Waste عبر {provider}',
    greeting: 'مرحبًا {name}،',
    explanation:
      'تلقّينا طلبًا لإعادة تعيين كلمة مرور حسابك على Too Fresh To Waste. لكنّ حسابك أُنشئ عبر **تسجيل الدخول بـ {provider}**، ولا ترتبط به أي كلمة مرور.',
    instruction: 'للوصول إلى حسابك، سجّل الدخول ببساطة عبر {provider} باستخدام الزر أدناه.',
    button: 'تسجيل الدخول عبر {provider}',
    notice: 'إذا لم تطلب ذلك، فلا حاجة لأي إجراء: حسابك آمن ولم يتمّ إجراء أي تغيير عليه.',
    text: [
      'مرحبًا {name}،',
      '',
      'تلقّينا طلبًا لإعادة تعيين كلمة مرور حسابك على Too Fresh To Waste.',
      'لكنّ حسابك أُنشئ عبر تسجيل الدخول بـ {provider}، ولا ترتبط به أي كلمة مرور.',
      '',
      'للوصول إلى حسابك، سجّل الدخول عبر {provider} من هنا: {url}',
      '',
      'إذا لم تطلب ذلك، فلا حاجة لأي إجراء: حسابك آمن.',
      '',
      'مع أطيب التحيات،',
      'فريق Too Fresh To Waste',
    ],
  },
  waitlist: {
    subject: 'أنت على قائمة الإطلاق! 🚀 Too Fresh To Waste',
    preview: 'أنت على قائمة إطلاق Too Fresh To Waste! 🚀',
    greeting: 'أنت على القائمة! 🚀',
    thanks: 'شكرًا لتسجيلك، لقد حجزنا مكانك على قائمة إطلاق Too Fresh To Waste.',
    launchFollowUp: 'ستصلك رسالة فور توفّر التطبيق وجاهزيته للتحميل.',
    listIntro: 'إليك ما ينتظرك:',
    items: [
      '🛍️ سلال مفاجأة من المطاعم والمخابز القريبة منك بخصم يصل إلى 70%',
      '📍 اكتشف المحلات القريبة التي تحدّ من هدر الطعام كل يوم',
      '🌱 اجمع النقاط واربح الجوائز وساعد كوكبنا، كل ذلك في تطبيق واحد',
    ],
    registered: 'البريد الإلكتروني المسجّل: {email}',
    text: [
      'أنت على القائمة! 🚀',
      '',
      'شكرًا لتسجيلك في قائمة إطلاق Too Fresh To Waste.',
      '',
      'ستصلك رسالة فور توفّر التطبيق.',
      '',
      'فريق Too Fresh To Waste',
    ],
  },
};

export const EMAIL_MESSAGES: Readonly<Record<EmailLocale, EmailMessages>> = { en, fr, ar };

export function emailMessages(locale: EmailLocale): EmailMessages {
  return EMAIL_MESSAGES[locale];
}

import type { ErrorCode } from './en';

/** Error messages, French. Keys and placeholders mirror `en.ts`. */
export const FR: Readonly<Record<ErrorCode, string>> = {
  BAD_REQUEST: 'Cette demande n’a pas pu être traitée.',
  UNAUTHORIZED: 'Veuillez vous connecter pour continuer.',
  FORBIDDEN: 'Vous n’avez pas l’autorisation de faire cela.',
  NOT_FOUND: 'Nous n’avons pas trouvé ce que vous cherchez.',
  ROUTE_NOT_FOUND: 'Cette page ou action n’existe pas.',
  METHOD_NOT_ALLOWED: 'Cette action n’est pas autorisée ici.',
  NOT_IMPLEMENTED: 'Cette action n’est pas encore disponible.',
  CONFLICT: 'Cela entre en conflit avec l’état actuel. Actualisez et réessayez.',
  GONE: 'Ce n’est plus disponible.',
  PAYLOAD_TOO_LARGE: 'Ce que vous avez envoyé est trop volumineux.',
  UNPROCESSABLE: 'Impossible de traiter cette demande. Vérifiez les informations et réessayez.',
  TOO_MANY_REQUESTS: 'Trop de tentatives. Patientez un instant puis réessayez.',
  INTERNAL_ERROR: 'Un problème est survenu de notre côté. Veuillez réessayer.',
  INTERNAL_ERROR_WITH_ID:
    'Un problème est survenu de notre côté. Si cela persiste, contactez le support avec l’identifiant de l’erreur.',
  SERVICE_UNAVAILABLE: 'Ce service est temporairement indisponible. Veuillez réessayer plus tard.',
  TIMEOUT: 'Cela a pris trop de temps. Veuillez réessayer.',
  ACCESS_DENIED: 'Vous n’avez pas accès à ceci.',
  AUTH_REQUIRED: 'Veuillez vous connecter pour continuer.',
  ADMIN_REQUIRED: 'Seuls les administrateurs peuvent faire cela.',
  MODERATOR_REQUIRED: 'Seuls les administrateurs et modérateurs peuvent faire cela.',
  INVALID_ID: 'Ce lien ou identifiant n’est pas valide.',
  INVALID_DATE: 'Saisissez une date valide.',
  DATE_RANGE_REQUIRED: 'Choisissez une date de début et une date de fin.',
  DATE_RANGE_ORDER: 'La date de début doit précéder la date de fin.',
  DATE_RANGE_TOO_LONG: 'Choisissez une période de {maxDays} jours maximum.',
  INVALID_PERIOD: 'Choisissez une de ces périodes : {allowed}.',
  INVALID_PAGINATION: 'Cette demande de page n’est pas valide.',
  INVALID_EXPORT_FORMAT: 'Choisissez JSON ou CSV.',
  INVALID_STATUS: 'Choisissez un de ces statuts : {allowed}.',
  INVALID_FILTERS: 'Ces filtres ne sont pas valides : {details}',
  RATE_LIMITED: 'Trop de tentatives. Réessayez dans {seconds} secondes.',
  EMAIL_ALREADY_REGISTERED: 'Un compte existe déjà avec cette adresse e-mail.',
  PHONE_ALREADY_REGISTERED: 'Ce numéro est déjà associé à un autre compte.',
  USER_ALREADY_EXISTS: 'Un compte avec ces informations existe déjà.',
  USER_NOT_FOUND: 'Nous n’avons pas trouvé ce compte.',
  RESOURCE_NOT_FOUND: 'Nous n’avons pas trouvé cet élément.',
  REFUND_ALREADY_REQUESTED: 'Un remboursement a déjà été demandé pour cette commande.',
  ZONE_NAME_TAKEN: 'Une zone portant ce nom existe déjà.',
  ADMIN_CONTEXT_MISSING: 'Votre session administrateur est incomplète. Reconnectez-vous.',
  ANNOUNCEMENT_NOT_FOUND: 'Cette annonce n’existe plus.',
  ORDER_CANNOT_BE_CANCELLED: 'Cette commande ne peut plus être annulée.',
  ORDER_NOT_REFUNDABLE:
    'Cette commande ne peut pas être remboursée dans son état de paiement actuel.',
  CONFIG_INVALID: 'Cette configuration n’est pas valide : {details}',
  CONFIG_IMPORT_INVALID: 'La configuration importée n’est pas valide : {details}',
  CONFIG_IMPORT_NOT_OBJECT: 'Le fichier importé n’est pas une configuration valide.',
  CONFIG_VERSION_NOT_FOUND: 'La version {version} de la configuration n’existe pas.',
  CONFIG_NOT_FOUND: 'Aucune configuration système active.',
  DAYS_OUT_OF_RANGE: 'Choisissez entre 1 et 365 jours.',
  HOURS_OUT_OF_RANGE: 'Choisissez entre 1 et 168 heures (7 jours).',
  DELETED_OFFER_NOT_FOUND: 'Cette offre supprimée n’existe plus.',
  DRIVER_NOT_FOUND: 'Nous n’avons pas trouvé ce livreur.',
  TRIAL_EXTENSION_REQUIRED:
    'Indiquez une nouvelle fin d’essai ou un nombre de jours de prolongation.',
  TRIAL_END_IN_PAST: 'La fin de l’essai doit être dans le futur.',
  REACTIVATION_DATE_IN_PAST: 'La date de réactivation doit être dans le futur.',
  ESTABLISHMENT_NOT_FOUND: 'Nous n’avons pas trouvé cet établissement.',
  AUDIT_LOGS_FAILED: 'Impossible de charger le journal d’audit. Réessayez plus tard.',
  ANALYTICS_FAILED: 'Impossible de charger ces chiffres. Réessayez plus tard.',
  GEOZONE_NOT_FOUND: 'Nous n’avons pas trouvé cette zone.',
  ORDER_NOT_FOUND: 'Nous n’avons pas trouvé cette commande.',
  CASH_REFUND_NOT_COMPLETED:
    'Seule une commande en espèces terminée peut être remboursée. Annulez plutôt la commande.',
  TEAM_MEMBER_NOT_FOUND: 'Nous n’avons pas trouvé ce membre de l’équipe.',
  TEAM_ROLE_NOT_EDITABLE:
    'Seuls les membres administrateurs et modérateurs peuvent être modifiés ici.',
  TEAM_NOT_MEMBER: 'Cette personne ne fait pas partie de l’équipe.',
  TEAM_CANNOT_REMOVE_SELF: 'Vous ne pouvez pas vous retirer de l’équipe.',
  ESTABLISHMENT_NOT_PENDING:
    'Seuls les établissements en attente peuvent être approuvés ou refusés.',
  ESTABLISHMENT_CANNOT_RETURN_TO_PENDING:
    'Un établissement ne peut pas revenir en attente de validation. Suspendez-le ou fermez-le plutôt.',
  REASON_REQUIRED: 'Indiquez la raison de cette action.',
  ORDER_ALREADY_REFUNDED: 'Cette commande a déjà été remboursée.',
  TICKET_NOT_FOUND: 'Nous n’avons pas trouvé ce ticket.',
  UNKNOWN_BULK_ACTION: 'Cette action groupée n’est pas prise en charge : {action}',
  BULK_ACTION_INTERRUPTED:
    'L’action s’est arrêtée sur une erreur inattendue avant de traiter cette offre. Vérifiez-la et réessayez.',
  OFFER_NOT_FOUND: 'Cette offre n’est plus disponible.',
  DASHBOARD_TOO_MANY_WIDGETS: 'Un tableau de bord peut contenir 20 widgets au maximum.',
  DASHBOARD_NO_WIDGETS: 'Ajoutez au moins un widget.',
  DASHBOARD_NOT_FOUND: 'Nous n’avons pas trouvé ce tableau de bord.',
  DASHBOARD_NAME_TAKEN: 'Un tableau de bord porte déjà ce nom.',
  DASHBOARD_FORBIDDEN: 'Vous n’avez pas l’autorisation de modifier ce tableau de bord.',
  DASHBOARD_TEMPLATE_NOT_FOUND:
    'Ce modèle de tableau de bord n’est pas disponible pour votre compte.',
  DASHBOARD_TEMPLATE_INVALID: 'Ce modèle de tableau de bord est mal configuré.',
  WIDGET_NOT_FOUND: 'Nous n’avons pas trouvé ce widget.',
  WIDGET_POSITION_CONFLICT: 'Un autre widget occupe déjà la ligne {row}, colonne {column}.',
  WIDGET_POSITION_START: 'Les widgets commencent à la ligne 1, colonne 1.',
  WIDGET_HEIGHT_RANGE: 'Un widget fait de 1 à 6 lignes de haut.',
  WIDGET_WIDTH_RANGE: 'Un widget fait de 1 à 12 colonnes de large.',
  INVALID_ROLE: 'Ce rôle n’est pas valide.',
  ACCESS_BLOCKED_SUSPICIOUS: 'L’accès est temporairement bloqué en raison d’une activité suspecte.',
  ACCOUNT_ALREADY_VERIFIED: 'Ce compte est déjà vérifié.',
  ACCOUNT_INACTIVE: 'Ce compte n’est plus actif.',
  CSRF_REQUIRED: 'Il manque un jeton de sécurité à votre session. Actualisez la page et réessayez.',
  CSRF_INVALID:
    'La vérification de sécurité de votre session a échoué. Actualisez la page et réessayez.',
  GOOGLE_TOKEN_INVALID: 'La connexion Google n’a pas pu être vérifiée. Veuillez réessayer.',
  GOOGLE_EMAIL_UNVERIFIED: 'L’adresse e-mail de votre compte Google n’est pas vérifiée.',
  GOOGLE_EMAIL_MISSING: 'Votre compte Google n’a pas d’adresse e-mail.',
  GOOGLE_SIGN_IN_UNAVAILABLE:
    'La connexion avec Google n’est pas disponible pour le moment. Veuillez réessayer plus tard.',
  GOOGLE_SIGNUP_UNAVAILABLE:
    'Impossible de créer un compte avec Google pour le moment. Veuillez vous inscrire avec votre e-mail.',
  GOOGLE_ACCOUNT_EXISTS:
    'Ce compte Google est déjà associé à un compte. Connectez-vous avec Google.',
  GOOGLE_ACCOUNT_NOT_FOUND:
    'Il n’existe pas encore de compte pour cette adresse Google. Inscrivez-vous d’abord.',
  GOOGLE_SIGN_IN_STAFF:
    'Les comptes du personnel se connectent avec leur e-mail et leur mot de passe.',
  SIGNUPS_PAUSED: 'Impossible de créer un compte pour le moment. Veuillez réessayer plus tard.',
  ACCOUNT_DELETE_FAILED: 'Impossible de supprimer votre compte. Veuillez réessayer.',
  MFA_FAILED: 'La vérification en deux étapes n’a pas abouti. Veuillez réessayer.',
  MFA_NOT_ENABLED: 'La vérification en deux étapes n’est pas activée pour ce compte.',
  MFA_NO_BACKUP_CODES: 'Il n’y a pas de codes de secours pour ce compte.',
  MFA_SETUP_NOT_FOUND: 'Aucune configuration de vérification en deux étapes n’est en cours.',
  MFA_METHOD_NOT_FOUND: 'Cette méthode de vérification n’est pas configurée.',
  MFA_ALREADY_ENABLED: 'La vérification en deux étapes est déjà activée pour ce compte.',
  RECENT_SIGN_IN_REQUIRED:
    'Pour votre sécurité, déconnectez-vous, reconnectez-vous, puis réessayez.',
  MFA_TEMPORARILY_LOCKED:
    'Trop de codes incorrects. La vérification en deux étapes est suspendue sur ce compte pendant 15 minutes.',
  REAUTH_TEMPORARILY_LOCKED: 'Trop de mots de passe incorrects. Réessayez dans 15 minutes.',
  PASSWORD_RESET_FAILED: 'Impossible de réinitialiser votre mot de passe. Réessayez plus tard.',
  RESET_EMAIL_FAILED: 'Impossible d’envoyer l’e-mail de réinitialisation. Réessayez plus tard.',
  SESSION_SETUP_FAILED: 'Impossible de démarrer votre session. Veuillez réessayer.',
  RESET_TOKEN_INVALID:
    'Ce lien de réinitialisation est invalide ou a expiré. Demandez-en un nouveau.',
  SESSION_EXPIRED: 'Votre session a expiré. Veuillez vous reconnecter.',
  LINK_INVALID: 'Ce lien est invalide ou a expiré.',
  VERIFICATION_TOKEN_INVALID:
    'Ce lien de vérification est invalide ou a expiré. Demandez-en un nouveau.',
  VERIFICATION_CODE_INVALID: 'Le code de vérification est incorrect. Veuillez réessayer.',
  PASSWORD_CHANGE_NOT_REQUIRED: 'Ce compte n’a pas besoin de changer de mot de passe.',
  PASSWORD_POLICY:
    'Votre mot de passe doit contenir au moins 12 caractères, avec une majuscule, une minuscule, un chiffre et un de ces caractères : @$!%*?&.',
  PASSWORD_TOO_WEAK:
    'Ce mot de passe est trop facile à deviner. Essayez une phrase plus longue ou un mélange moins courant de mots et de caractères.',
  EMAIL_NOT_VERIFIED: 'Veuillez vérifier votre adresse e-mail avant de vous connecter.',
  REFRESH_TOKEN_MISSING: 'Votre session a expiré. Veuillez vous reconnecter.',
  SESSION_NOT_FOUND: 'Cette session n’existe plus.',
  TENANT_CONTEXT_MISSING: 'Votre compte n’est pas encore rattaché à une entreprise.',
  EMAIL_REQUIRED: 'Saisissez votre adresse e-mail.',
  VERIFICATION_SESSION_EXPIRED:
    'Votre session de vérification a expiré. Veuillez vous reconnecter.',
  SIGN_IN_FAILED: 'Impossible de vous connecter. Veuillez réessayer.',
  FILE_DELETE_FAILED: 'Impossible de supprimer le fichier. Veuillez réessayer.',
  FILE_TYPE_UNKNOWN: 'Nous n’avons pas reconnu ce type de fichier.',
  FILE_URL_FAILED: 'Impossible d’ouvrir le fichier. Veuillez réessayer.',
  FILE_EMPTY: 'Ce fichier est vide.',
  FILE_TYPE_MISMATCH: 'Le contenu de ce fichier ne correspond pas à son type.',
  FILE_NOT_FOUND: 'Nous n’avons pas trouvé ce fichier.',
  FILE_TOO_LARGE: 'Ce fichier dépasse {maxMb} Mo.',
  FILE_TYPE_NOT_ALLOWED: 'Ce type de fichier n’est pas autorisé.',
  FILE_UPLOAD_FAILED: 'Impossible d’envoyer le fichier. Veuillez réessayer.',
  IMAGE_PROCESSING_FAILED: 'Impossible de traiter cette image. Essayez-en une autre.',
  FILE_REQUIRED: 'Choisissez un fichier à envoyer.',
  FILE_UPLOAD_UNREADABLE:
    'Nous n’avons pas pu lire cet envoi. Choisissez un seul fichier et réessayez.',
  STORAGE_UNAVAILABLE:
    'Le stockage de fichiers est temporairement indisponible. Réessayez plus tard.',
  PRO_PLAN_REQUIRED: 'Cette fonctionnalité nécessite un abonnement Pro.',
  APP_UPDATE_REQUIRED: 'Veuillez mettre à jour l’application pour continuer.',
  DONATION_FAILED: 'Impossible d’enregistrer le don. Veuillez réessayer.',
  DONATION_STATS_FAILED: 'Impossible de charger les chiffres des dons. Réessayez plus tard.',
  DONATION_NOTHING_PENDING: 'Vos dons ont déjà leur objectif : aucun n’attend votre choix.',
  ORDER_TOTAL_INVALID: 'Le total de la commande doit être supérieur à zéro.',
  DRIVER_CASH_CHANGED:
    'Les données d’espèces ont changé pendant l’enregistrement. Veuillez réessayer.',
  DRIVER_PROFILE_NOT_FOUND: 'Votre profil de livreur n’est pas configuré. Contactez l’équipe TFTW.',
  AMOUNT_ABOVE_ZERO: 'Saisissez un montant supérieur à zéro.',
  AMOUNT_REQUIRED: 'Saisissez le montant remis.',
  DRIVER_BUSY: 'Terminez votre livraison en cours avant d’accepter une autre commande.',
  DRIVER_NO_PENDING_RECOVERY: 'Aucune livraison échouée n’attend de décision.',
  DRIVER_ORDER_TAKEN: 'Cette commande a déjà été prise par un autre livreur.',
  DRIVER_ORDER_NOT_YOURS: 'Cette commande ne vous est pas attribuée, ou a déjà avancé.',
  DRIVER_CASH_MISMATCH:
    'Le montant encaissé ne correspond pas à cette commande. Vérifiez-le et réessayez.',
  DRIVER_FLOAT_INSUFFICIENT: 'Le livreur ne détient que {amount} TND de fonds de caisse.',
  DRIVER_UNKNOWN: 'Nous n’avons pas trouvé ce livreur.',
  DRIVER_MERCHANT_FAULT_RETURN:
    'Si le commerçant est en faute, rendez-lui la nourriture et récupérez le paiement.',
  DRIVER_ALREADY_COLLECTED:
    'Vous avez déjà récupéré et payé cette commande. Signalez plutôt un problème, pour que la nourriture et l’argent soient comptabilisés.',
  DELIVERY_CODE_INVALID:
    'Ce code n’est pas le bon. Demandez au client le code affiché sur sa commande.',
  DELIVERY_LOCKED:
    'Cette livraison est bloquée après trop de codes erronés. Contactez le support pour la débloquer.',
  DRIVER_OFFLINE: 'Passez en ligne pour accepter des commandes.',
  DRIVER_REPORT_LIMIT_REACHED:
    'Vous avez envoyé le nombre maximal de signalements pour cette commande. Appelez l’équipe TFTW si le problème continue.',
  DRIVER_REPORT_NOT_FOUND: 'Nous n’avons pas trouvé ce signalement de livreur.',
  DRIVER_REPORT_ID_REUSED: 'Ce signalement n’a pas pu être envoyé. Veuillez réessayer.',
  DOCUMENT_ID_REQUIRED: 'Précisez de quel document supplémentaire il s’agit.',
  DOCUMENT_TYPE_INVALID: 'Ce type de document n’est pas valide.',
  DOCUMENT_REQUIRED: 'Choisissez un document à envoyer.',
  DOCUMENTS_NOT_FOUND: 'Aucun document n’a été envoyé pour cet établissement.',
  DOCUMENT_PDF_ONLY: 'Les documents légaux doivent être au format PDF.',
  DOCUMENT_CHANGED_MEANWHILE:
    'Ce document a été modifié au même moment depuis une autre session. Actualisez la page et réessayez.',
  LOCATION_ALREADY_REGISTERED:
    'Cette adresse commerciale est déjà enregistrée. Si c’est la vôtre, contactez le support.',
  LOCATION_OUTSIDE_TUNISIA: 'Placez le repère sur votre commerce, en Tunisie, puis réessayez.',
  ESTABLISHMENT_LIMIT_REACHED:
    'Vous avez déjà un établissement. Créez une organisation pour ajouter d’autres adresses.',
  ESTABLISHMENT_PHOTOS_LIMIT_REACHED:
    'Votre commerce a déjà toutes les photos qu’il peut avoir. Retirez-en une, puis ajoutez la nouvelle.',
  INVALID_NUMBER: 'Saisissez un nombre valide.',
  ESTABLISHMENT_NOT_YOURS: 'Vous ne pouvez gérer que votre propre établissement.',
  FAVORITE_LIST_NAME_TAKEN: 'Vous avez déjà une liste portant ce nom.',
  FAVORITE_LIST_NOT_FOUND: 'Nous n’avons pas trouvé cette liste.',
  FAVORITE_NOT_FOUND: 'Ce favori n’existe plus.',
  FAVORITE_ALREADY_ADDED: 'C’est déjà dans vos favoris.',
  FAVORITE_ALREADY_IN_LIST: 'C’est déjà dans cette liste.',
  INVALID_COORDINATES: 'Cette position n’est pas valide.',
  ESTABLISHMENT_LOCATION_MISSING: 'Cet établissement n’a pas encore de position.',
  GEOCODING_FAILED: 'Impossible de trouver cette adresse. Veuillez réessayer.',
  GEOCODING_UNAVAILABLE:
    'La recherche d’adresse est temporairement indisponible. Réessayez plus tard.',
  SAVED_LOCATION_NOT_FOUND: 'Nous n’avons pas trouvé ce lieu enregistré.',
  LOCATION_PREFERENCES_NOT_FOUND: 'Vos paramètres de localisation sont introuvables.',
  STOCK_INSUFFICIENT: 'Il ne reste pas assez de stock.',
  STOCK_RESERVATION_INVALID: 'Le stock réservé ne correspond pas à cette modification.',
  RESERVATION_HELD_BY_ORDERS:
    "Des commandes de clients retiennent une partie de ces paniers. Vous pouvez en libérer jusqu'à {releasable}.",
  INVENTORY_ITEM_NOT_FOUND: 'Nous n’avons pas trouvé cet article dans votre stock.',
  LOYALTY_INSUFFICIENT_POINTS:
    'Vous n’avez pas assez de points. Vous avez {available} points disponibles.',
  LOYALTY_NOT_ENOUGH_POINTS: 'Vous n’avez pas assez de points pour cela.',
  LOYALTY_ACCOUNT_EXISTS: 'Ce compte a déjà un compte fidélité.',
  LOYALTY_ACCOUNT_NOT_FOUND: 'Votre compte fidélité n’est pas encore créé.',
  CHALLENGE_NOT_ENDED: 'Aucun défi n’est encore terminé : il n’y a pas de prix à réclamer.',
  REFERRER_NOT_FOUND: 'Ce lien de parrainage n’est pas valide.',
  LEADERBOARD_NOT_LISTED: 'Vous n’êtes pas dans le classement.',
  PRIZE_NO_POINTS:
    'Les prix vont aux joueurs qui ont gagné des points cette saison. Vous n’en aviez aucun à sa fin.',
  LEADERBOARD_CLAIM_GRAND_PRIZE:
    'Vous êtes dans le haut du classement : réclamez le grand prix plutôt qu’une réduction.',
  MODERATION_CONFLICT: 'Impossible d’appliquer : le compte a déjà une action incompatible.',
  MODERATION_ACTION_NOT_FOUND: 'Nous n’avons pas trouvé cette action de modération.',
  MODERATION_RATE_LIMITED: 'Trop d’actions de modération. Réessayez dans {seconds} secondes.',
  MODERATION_ACTION_NOT_ACTIVE: 'Seules les actions actives peuvent être révoquées.',
  REPORT_RATE_LIMITED: 'Vous avez envoyé trop de signalements. Réessayez dans {seconds} secondes.',
  REPORT_NOT_FOUND: 'Nous n’avons pas trouvé ce signalement.',
  REPORT_NOT_ASSIGNED: 'Ce signalement est attribué à quelqu’un d’autre.',
  MODERATION_NOT_OWNER: 'Vous ne pouvez modifier que les actions que vous avez créées.',
  REPORT_DUPLICATE: 'Vous avez déjà signalé ceci au cours des dernières 24 heures.',
  BULK_TOO_LARGE: 'Envoyez à {max} destinataires au maximum à la fois.',
  SMS_OPT_OUT_FAILED: 'Impossible de mettre à jour les préférences SMS. Veuillez réessayer.',
  INVALID_PHONE: 'Saisissez un numéro valide, par exemple +21620123456.',
  WEBHOOK_INVALID: 'Cette requête webhook n’est pas valide.',
  SMS_OPT_OUT_NOT_FOUND: 'Aucune désinscription SMS pour ce numéro.',
  SMS_PAYLOAD_INVALID: 'Un SMS doit avoir un titre et un message.',
  OFFER_SLOT_REQUIRED: 'Ajoutez au moins un créneau de retrait.',
  OFFER_START_IN_PAST: 'La date de début ne peut pas être dans le passé.',
  OFFER_END_BEFORE_START: 'La date de fin doit être après la date de début.',
  OFFER_HAS_RESERVATIONS:
    'Cette offre a des réservations en cours. Attendez qu’elles se terminent ou annulez-les d’abord.',
  OFFER_DISCOUNT_OUT_OF_RANGE:
    'La réduction doit être comprise entre 40% et 90%. Vos prix donnent {discount}%.',
  OFFER_PRICE_ORDER: 'Le prix réduit doit être inférieur au prix d’origine.',
  OFFER_SLOT_CAPACITY: 'Autorisez au moins une commande par créneau.',
  IMAGES_REQUIRED: 'Ajoutez au moins une image.',
  OFFER_QUANTITY_UNAVAILABLE: 'Il ne reste pas assez de paniers.',
  OFFER_STATE_UNCHANGED: 'Cette offre est déjà dans cet état.',
  OFFER_PRICES_REQUIRED: 'Saisissez le prix d’origine et le prix réduit.',
  OFFER_SLOT_ORDER: 'Un créneau de retrait doit commencer avant de finir.',
  QUANTITY_ABOVE_ZERO: 'La quantité doit être supérieure à zéro.',
  OFFER_EXPIRED: 'Cette offre a expiré.',
  OFFER_NOT_ACTIVE: 'Cette offre n’est pas disponible pour le moment.',
  OFFER_NOT_YOURS: 'Vous ne pouvez gérer que les offres de votre établissement.',
  OFFER_STATUS_NOT_ALLOWED:
    'Vous pouvez seulement mettre une offre en ligne, en brouillon, l’annuler ou la marquer épuisée.',
  ORDER_NEEDS_OFFER: 'Ajoutez au moins une offre à votre commande.',
  PICKUP_EXTENSION_NOT_ALLOWED:
    'L’heure de retrait ne peut pas être prolongée pour cette commande.',
  ORDER_INVALID_TRANSITION: 'Cette commande ne peut pas passer de {from} à {to}.',
  CASH_PICKUP_ONLY:
    'Le paiement en espèces au comptoir est réservé au retrait. Pour la livraison, payez le livreur ou en ligne.',
  PAY_ON_DELIVERY_ONLY:
    'Le paiement à la livraison est réservé aux commandes livrées. Pour le retrait, payez au comptoir ou en ligne.',
  DELIVERY_ADDRESS_REQUIRED:
    'Ajoutez une adresse de livraison pour vous faire livrer cette commande.',
  CUSTOMER_NOT_FOUND: 'Nous n’avons pas trouvé ce client.',
  ORDER_CREATE_FAILED: 'Impossible de passer votre commande. Veuillez réessayer.',
  INVALID_CURSOR: "Ce lien de page n'est plus valide. Rechargez la liste.",
  PICKUP_CODE_INVALID: 'Ce code de retrait n’est pas valide.',
  PICKUP_QR_REQUIRED: 'Scannez le code QR du client pour confirmer le retrait.',
  PICKUP_EXTENSION_NOT_FOUND: 'Aucune demande de prolongation pour cette commande.',
  ORDER_OFFERS_UNAVAILABLE: 'Certains articles de votre commande ne sont plus disponibles.',
  PICKUP_MERCHANT_ONLY: 'Seul l’établissement peut confirmer ce retrait.',
  PICKUP_OWNER_ONLY: 'Seul le client qui a passé la commande peut confirmer le retrait.',
  PICKUP_DELIVERY_ORDER:
    'Cette commande est à livrer, elle ne peut donc pas être retirée au comptoir.',
  ORDER_NOT_CANCELLABLE: 'Cette commande ne peut plus être annulée.',
  ORDER_OUT_FOR_DELIVERY:
    'Cette commande est déjà en cours de livraison et ne peut plus être annulée. Si la livraison ne peut pas aboutir, le livreur le signalera.',
  ORDER_ALREADY_CANCELLED: 'Cette commande a déjà été annulée.',
  ORDER_NOT_LOCKED: 'Cette commande n’est pas verrouillée.',
  ORDER_STATUS_NOT_SETTABLE:
    'Le statut {status} ne peut pas être défini directement. Utilisez l’action correspondante.',
  ORDER_PAYMENT_NOT_VERIFIED:
    'Cette commande ne peut pas encore être confirmée : son paiement en ligne n’a pas été confirmé.',
  ORDER_NOT_YOURS: 'Vous ne pouvez pas gérer cette commande.',
  INVITATION_ALREADY_PENDING: 'Cette adresse a déjà une invitation en attente.',
  ORGANIZATION_LAST_ESTABLISHMENT:
    'Une organisation doit garder au moins un établissement. Supprimez plutôt l’organisation.',
  ORGANIZATION_ESTABLISHMENT_NOT_FOUND: 'Cet établissement ne fait pas partie de l’organisation.',
  ESTABLISHMENT_REQUIRED: 'Choisissez un établissement.',
  INVITATION_EXPIRED: 'Cette invitation a expiré.',
  INVITATION_NOT_VALID: 'Cette invitation n’est plus valide.',
  INVITATION_NOT_FOUND: 'Nous n’avons pas trouvé cette invitation.',
  INVITATION_NOT_PENDING: 'Seules les invitations en attente peuvent être révoquées.',
  ORGANIZATION_OWNER_ONLY: 'Seul le propriétaire de l’organisation peut faire cela.',
  ORGANIZATION_NOT_FOUND: 'Nous n’avons pas trouvé cette organisation.',
  ORGANIZATION_ESTABLISHMENT_MISMATCH: 'Cet établissement n’appartient pas à l’organisation.',
  ORGANIZATION_ESTABLISHMENT_EXISTS: 'Cet établissement fait déjà partie de l’organisation.',
  ORGANIZATION_LIMIT_REACHED:
    'Vous avez déjà une organisation. Chaque commerçant ne peut en avoir qu’une.',
  ORGANIZATION_NOT_YOURS: 'Vous ne pouvez consulter que votre propre organisation.',
  PAYOUT_ALREADY_RUNNING:
    'Un versement est déjà en cours. Attendez qu’il se termine avant d’en lancer un autre.',
  ORDER_NOT_AWAITING_PAYMENT: 'Cette commande n’attend pas de paiement.',
  PAYMENT_NOT_FOUND: 'Nous n’avons pas trouvé ce paiement.',
  PAYMENT_ALREADY_SUCCEEDED:
    'Votre paiement précédent a bien abouti. Votre commande a été mise à jour.',
  PAYMENT_VERIFY_FAILED: 'Impossible de vérifier le statut du paiement. Veuillez réessayer.',
  MERCHANT_NOT_FOUND: 'Nous n’avons pas trouvé ce commerçant.',
  PAYMENT_AMOUNT_INVALID: 'Le montant du paiement n’est pas valide.',
  PAYMENT_FAILED: 'Le paiement n’a pas pu démarrer. Veuillez réessayer.',
  PAYMENT_UNAVAILABLE: 'Le paiement en ligne est temporairement indisponible. Réessayez plus tard.',
  SUBSCRIPTION_NOT_YOURS: 'Vous ne pouvez gérer que l’abonnement de votre établissement.',
  SUBSCRIPTION_RENEW_TOO_EARLY:
    'Votre abonnement est actif encore {days} jours. Vous pourrez le renouveler quand il en restera moins de 7.',
  COMMUNITY_FUND_NO_ESTABLISHMENT:
    'Nous n’avons pas trouvé l’établissement lié à votre compte : il n’y a pas encore de fonds communautaire à afficher.',
  REVIEW_NOT_YOURS: 'Vous ne pouvez modifier que vos propres avis.',
  REVIEW_ORDER_NOT_COMPLETED:
    'Vous pourrez donner votre avis une fois la commande récupérée ou livrée.',
  REVIEW_ORDER_NOT_YOURS: 'Vous ne pouvez évaluer que vos propres commandes.',
  REVIEW_ESTABLISHMENT_INACTIVE:
    'Cet établissement n’est pas actif et ne peut donc pas être évalué.',
  REVIEW_OWN_ESTABLISHMENT: 'Vous ne pouvez pas évaluer votre propre établissement.',
  REVIEW_FAILED: 'Impossible d’enregistrer l’avis. Veuillez réessayer.',
  REVIEWS_LOAD_FAILED: 'Impossible de charger les avis. Veuillez réessayer.',
  REVIEW_OFFER_MISMATCH: 'Cette offre n’appartient pas à l’établissement évalué.',
  REVIEW_ORDER_MISMATCH: 'Cette commande ne vient pas de l’établissement évalué.',
  REVIEW_OFFER_NOT_IN_ORDER: 'Cette offre ne fait pas partie de la commande évaluée.',
  REVIEW_ORDER_REQUIRED: 'Choisissez la commande que vous voulez évaluer.',
  REVIEW_OFFER_REQUIRED: 'Choisissez l’offre que vous voulez évaluer.',
  REVIEW_NOT_FOUND: 'Nous n’avons pas trouvé cet avis.',
  REVIEWER_INACTIVE: 'Ce compte ne peut pas publier d’avis.',
  REVIEW_ALREADY_REPORTED: 'Vous avez déjà signalé cet avis.',
  REVIEW_ALREADY_EXISTS: 'Vous avez déjà laissé un avis.',
  PASSWORD_OAUTH_ACCOUNT:
    'Ce compte se connecte avec Google : il n’a pas de mot de passe à définir.',
  CURRENT_PASSWORD_INCORRECT: 'Votre mot de passe actuel est incorrect.',
  FIRST_NAME_REQUIRED: 'Saisissez votre prénom.',
  LAST_NAME_REQUIRED: 'Saisissez votre nom.',
  PASSWORD_REQUIRED: 'Saisissez votre mot de passe.',
  VERIFICATION_SEND_FAILED: 'Impossible d’envoyer le code de vérification. Veuillez réessayer.',
  INVALID_SETTING: 'Ce paramètre n’est pas valide.',
  MAX_DISTANCE_RANGE: 'Choisissez une distance entre 100 m et 50 km.',
  VERIFICATION_ATTEMPTS_EXCEEDED: 'Trop de tentatives. Demandez un nouveau code.',
  MIN_DISCOUNT_RANGE: 'Choisissez une réduction minimale entre 0% et 100%.',
  CONSENT_NOT_FOUND: 'Aucun consentement actif de ce type.',
  VERIFICATION_CODE_MISSING: 'Demandez d’abord un code de vérification.',
  PHONE_MISMATCH: 'Ce numéro ne correspond pas à celui en cours de vérification.',
  PHONE_VERIFICATION_UNAVAILABLE:
    'La vérification du téléphone est temporairement indisponible. Réessayez plus tard.',
  ACCOUNT_CREATE_FAILED: 'Impossible de créer votre compte. Veuillez réessayer.',
  USER_NOT_DELETED: 'Ce compte n’est pas supprimé.',
  USER_ANONYMIZED: 'Ce compte a été effacé et ne peut plus être restauré.',
  USER_RESTORE_WINDOW_ENDED:
    'Ce compte a été fermé il y a plus de 30 jours et ne peut plus être restauré.',
  USER_ACCOUNT_CLOSED: 'Ce compte est fermé. Restaurez-le avant de changer son statut.',
  USER_STATUS_USE_DELETE: 'Pour fermer ou effacer un compte, utilisez Supprimer.',
  VERIFICATION_CODE_EXPIRED: 'Ce code a expiré. Demandez-en un nouveau.',
  BALLOT_NOT_OPEN: 'Le vote n’est pas ouvert pour le moment.',
  BALLOT_CLOSED: 'Le vote est terminé.',
  NOT_ELIGIBLE: 'Vous n’êtes pas éligible au vote de cette édition.',
  ALREADY_VOTED: 'Vous avez déjà voté pour cette édition.',
  INVALID_PRIZE: 'Ce prix ne fait pas partie du vote.',
  NO_ACTIVE_CYCLE: 'Il n’y a pas de vote communautaire en ce moment.',
  FIELD_LOCKED_AFTER_ACTIVATION: 'Ce champ ne peut plus être modifié : la saison a commencé.',
  VOTE_FIRST_TO_SEE_RESULTS: 'Votez d’abord pour voir les résultats.',
  VOTING_CYCLE_EXISTS: 'Un autre vote est déjà en cours.',
  VOTING_CYCLE_CHANGED: 'Ce vote a changé pendant votre modification. Actualisez et réessayez.',
  VOTING_CYCLE_INVALID_STATE:
    'Cette action n’est pas disponible tant que le vote est à l’état {status}.',
  VOTING_CLAIM_FINAL: 'Cette demande de prix est clôturée et ne peut plus être modifiée.',
  VOTING_CYCLE_NOT_DRAFT: 'Seul un vote en brouillon peut être modifié ainsi.',
  VOTING_NO_COMPLETED_CYCLE: 'Aucun vote terminé n’a encore de prix à réclamer.',
  VOTING_PRIZE_TOP_ONLY:
    'Le grand prix revient aux {count} premiers du classement ayant sauvé {bags} paniers ou plus cette saison.',
  VOTING_CLAIM_NOT_FOUND: 'Nous n’avons pas trouvé cette demande de prix.',
  VOTING_SNAPSHOT_RETRY_INVALID:
    'La liste des votants ne peut être reconstruite que pendant un vote ouvert et pas encore prêt.',
  VOTING_CYCLE_NOT_FOUND: 'Nous n’avons pas trouvé ce vote.',
  VOTING_PRIZE_ALREADY_CLAIMED: 'Vous avez déjà réclamé votre prix pour ce vote.',
  VOTING_DISCOUNT_LOCKED_AFTER_CLAIM:
    'La réduction de cette saison ne peut plus être modifiée : des joueurs l’ont déjà réclamée.',
  VOTING_SEASON_STARTS_IN_PAST:
    'Ce semestre est déjà terminé. Choisissez le semestre en cours ou un semestre suivant.',
  VOTING_SEASON_NOT_HALF_YEAR:
    'Une saison dure un semestre : du 1er janvier au 30 juin, ou du 1er juillet au 31 décembre. Choisissez l’un des deux.',
  VOTING_SEASON_ENDS_BEFORE_START:
    'Une saison doit se terminer après son début. Choisissez une date de fin postérieure à la date de début.',
  VOTING_SEASON_OVERLAPS:
    'Ces dates chevauchent une autre saison. Faites commencer cette saison une fois la précédente terminée.',
  VOTING_PRIZE_IMAGE_GONE:
    'Cette image de prix n’est plus dans notre stockage. Envoyez l’image à nouveau, puis enregistrez.',
  VALIDATION_FAILED: 'Certaines informations ne sont pas valides. Vérifiez-les et réessayez.',
  VALIDATION_REQUIRED: 'Ce champ est obligatoire.',
  VALIDATION_EMAIL: 'Saisissez une adresse e-mail valide.',
  VALIDATION_MIN_LENGTH: 'Saisissez au moins {min} caractères.',
  VALIDATION_MAX_LENGTH: 'Saisissez au maximum {max} caractères.',
  VALIDATION_LENGTH: 'Saisissez entre {min} et {max} caractères.',
  VALIDATION_MIN: 'Saisissez une valeur d’au moins {min}.',
  VALIDATION_MAX: 'Saisissez une valeur d’au plus {max}.',
  VALIDATION_NUMBER: 'Saisissez un nombre.',
  VALIDATION_INTEGER: 'Saisissez un nombre entier.',
  VALIDATION_POSITIVE: 'Saisissez un nombre supérieur à zéro.',
  VALIDATION_BOOLEAN: 'Choisissez oui ou non.',
  VALIDATION_DATE: 'Saisissez une date valide.',
  VALIDATION_ENUM: 'Choisissez une des options proposées.',
  VALIDATION_FORMAT: 'Ce n’est pas au format attendu.',
  VALIDATION_PHONE: 'Saisissez un numéro valide, par exemple +21620123456.',
  VALIDATION_URL: 'Saisissez un lien valide.',
  VALIDATION_ID: 'Cet identifiant n’est pas valide.',
  VALIDATION_TEXT: 'Saisissez du texte.',
  VALIDATION_LIST: 'Ce champ doit être une liste.',
  VALIDATION_LIST_MIN: 'Ajoutez au moins {min} éléments.',
  VALIDATION_LIST_MAX: 'Ajoutez au maximum {max} éléments.',
  VALIDATION_COORDINATE: 'Cette position n’est pas valide.',
  VALIDATION_NOT_ALLOWED: 'Ce champ n’est pas autorisé.',
  VALIDATION_INVALID: 'Cette valeur n’est pas valide.',
  ACCOUNT_LOCKED:
    'Trop de tentatives échouées. Votre compte est bloqué pour le moment ; réessayez plus tard.',
  INVALID_CREDENTIALS: 'L’adresse e-mail ou le mot de passe est incorrect.',
  LOGIN_TEMPORARILY_BLOCKED: 'Trop de tentatives de connexion. Patientez puis réessayez plus tard.',
  ACCOUNT_SUSPENDED: 'Ce compte est suspendu. Contactez le support pour obtenir de l’aide.',
  PASSWORD_REUSED: 'Choisissez un mot de passe différent de vos {count} derniers.',
  EMAIL_VERIFICATION_FAILED: 'Impossible de vérifier votre adresse e-mail. Veuillez réessayer.',
  VERIFICATION_RESEND_FAILED: 'Impossible d’envoyer l’e-mail de vérification. Veuillez réessayer.',
  QUERY_TOO_COMPLEX: 'Cette recherche est trop complexe. Simplifiez les filtres et réessayez.',
  TRIAL_EXPIRED: 'Votre abonnement a expiré. Renouvelez-le pour continuer.',
  OFFER_SLOT_CAPACITY_EXCEEDED:
    'Vos créneaux autorisent {capacity} commandes mais seulement {quantity} paniers sont disponibles. Réduisez les commandes par créneau ou ajoutez des paniers.',
  OFFER_CANNOT_REACTIVATE:
    'Seules les offres expirées, annulées ou épuisées peuvent être réactivées.',
  OFFER_CANNOT_TOGGLE:
    'Seules les offres actives ou en brouillon peuvent être activées ou désactivées.',
  OFFER_SUSPENDED: 'Notre équipe a suspendu cette offre, son statut ne peut donc pas être modifié.',
  OFFER_WINDOW_PASSED:
    'Cette offre est terminée. Réactivez-la avec de nouvelles dates pour la remettre en vente.',
  OFFER_CANCELLED:
    'Cette offre a été annulée. Réactivez-la avec de nouvelles dates pour la remettre en vente.',
  OFFER_PAUSED: 'Cette offre est en pause. Reprenez-la pour la remettre en vente.',
  OFFER_PAUSE_NOT_ALLOWED: 'Seule une offre en vente peut être mise en pause.',
  OFFER_NOT_PAUSED: 'Cette offre n’est pas en pause.',
  SHOP_PUBLISHING_STOPPED:
    'Un administrateur a annulé une de vos offres aujourd’hui. Rien d’autre ne peut être mis en vente avant demain.',
  SHOP_PAUSED:
    'Votre commerce est en pause. Reprenez les commandes pour mettre une offre en vente.',
  SHOP_ALREADY_PAUSED: 'Votre commerce est déjà en pause.',
  SHOP_NOT_PAUSED: 'Votre commerce n’est pas en pause.',
  DAILY_BAGS_UNAVAILABLE: 'Les paniers surprise programmés ne sont pas encore disponibles.',
  DAILY_BAG_NOT_FOUND: 'Ce panier surprise est introuvable.',
  DAILY_BAG_SETUP_NEEDED: 'Terminez d’abord la configuration de ce panier surprise.',
  DAILY_BAG_VALUE_PROMISE:
    'Confirmez que chaque panier contient des produits valant au moins son prix d’origine.',
  DAILY_BAG_SALE_TIME: 'Les paniers doivent être mis en vente avant la fin du retrait.',
  DAILY_BAG_STATE_UNCHANGED: 'Ce panier surprise est déjà dans cet état.',
  DYNAMIC_PRICE_DEEPEST_RANGE: 'Choisissez une réduction maximale entre 40 et 90 %.',
  DYNAMIC_PRICE_NOT_DEEPER: 'La réduction maximale doit dépasser la réduction du panier.',
  DAILY_BAG_CHANGED: 'Ce panier surprise vient d’être modifié. Rechargez-le et réessayez.',
  DAILY_BAG_SWITCHED_OFF: 'Ce panier surprise est désactivé. Activez-le pour le mettre en vente.',
  DAILY_BAG_PAUSED_TODAY:
    'Ce panier surprise est en pause pour aujourd’hui. Reprenez-le pour le mettre en vente.',
  DAILY_BAG_WINDOW_OVER: 'Le retrait d’aujourd’hui pour ce panier surprise est terminé.',
  DAILY_BAG_CANCELLED: 'Les paniers d’aujourd’hui ont été annulés. Remettez-les d’abord en vente.',
  DAILY_BAG_ALREADY_PUBLISHED:
    'Les paniers d’aujourd’hui sont déjà en vente. Mettez en pause ou reprenez l’offre elle-même.',
  DAILY_BAG_PUBLISH_FAILED:
    'Les paniers d’aujourd’hui n’ont pas pu être mis en vente automatiquement. Touchez Publier pour réessayer.',
  DAILY_BAG_OWNER_INACTIVE:
    'Les paniers d’aujourd’hui n’ont pas été mis en vente, car le compte du propriétaire du commerce n’est pas actif : son adresse e-mail n’est pas encore confirmée, ou le compte est suspendu. Dès qu’il est de nouveau actif, touchez Publier.',
  OFFER_FROM_DAILY_BAG:
    'Ce panier surprise est mis en vente selon son planning. Publiez-le depuis les paniers du jour.',
  OFFER_RESTORE_DAILY_BAG:
    'Les offres publiées depuis le planning de paniers surprise d’une boutique ne peuvent pas être restaurées : ce jour peut déjà en avoir une nouvelle. La boutique peut remettre elle-même le panier du jour en vente.',
  OFFER_END_IN_PAST: 'La date de fin doit être dans le futur.',
  OFFER_CHANGED: 'Cette offre a changé pendant votre modification. Actualisez et réessayez.',
  OFFER_QUANTITY_BELOW_COMMITTED:
    'Des clients ont déjà réservé ou acheté {committed} paniers de cette offre. La quantité ne peut pas être inférieure.',
  OFFER_NO_BAGS_LEFT:
    'Tous les paniers de cette offre sont réservés ou vendus. Augmentez la quantité pour la remettre en vente.',
  ESTABLISHMENT_PENDING_APPROVAL:
    'Votre établissement est en attente d’approbation. Vous pourrez publier des offres une fois qu’il aura été approuvé.',
  STORE_NOT_TRADING: 'Ce commerce ne prend pas de commandes pour le moment.',
  SAFETY_SUSPENSION_CANCELS_ORDERS:
    'Une suspension pour raison de sécurité annule toujours les commandes en cours. Choisissez de les annuler, ou un autre type de suspension.',
  ESTABLISHMENT_SUSPENDED:
    'Votre établissement est suspendu : les offres ne peuvent pas être publiées. Contactez le support.',
  ESTABLISHMENT_REJECTED:
    'Votre établissement n’a pas été approuvé : les offres ne peuvent pas être publiées. Contactez le support pour en savoir plus.',
  ESTABLISHMENT_INACTIVE:
    'Votre établissement est inactif. Réactivez-le avant de publier des offres.',
  PHONE_VERIFICATION_REQUIRED: 'Ajoutez votre numéro de téléphone pour passer commande.',
  INSUFFICIENT_STOCK: 'Certains articles de votre commande ne sont plus disponibles.',
  IDEMPOTENCY_KEY_INVALID: 'Nous n’avons pas pu passer votre commande. Veuillez réessayer.',
  IDEMPOTENCY_KEY_REUSED:
    'Cette commande a déjà été envoyée avec d’autres informations. Veuillez recommencer votre commande.',
  PICKUP_LOCKED: 'Le retrait est bloqué après trop de codes erronés. Contactez le support.',
  ORDER_NOT_READY: 'Cette commande n’est pas encore prête. Attendez la confirmation du commerçant.',
  CODE_EXPIRED: 'Ce code de retrait a expiré : la période de retrait est terminée.',
  PICKUP_ALREADY_DONE: 'Ce retrait a déjà été confirmé.',
  CANCELLATION_WINDOW_CLOSED:
    'Les commandes ne peuvent pas être annulées dans l’heure précédant le retrait.',
  CANCEL_WINDOW_CLOSED:
    'Une commande payée en ligne ne peut être annulée que dans les 30 minutes suivant le paiement. En cas de problème, signalez-le plutôt.',
  ORDER_ISSUE_NOT_ELIGIBLE: 'Ce problème ne peut pas être signalé pour cette commande.',
  ORDER_ISSUE_WINDOW_CLOSED:
    'Les problèmes doivent être signalés dans les 24 heures. Ce délai est dépassé pour cette commande.',
  ORDER_ISSUE_ALREADY_REPORTED:
    'Un problème a déjà été signalé pour cette commande. Notre équipe vous répondra par e-mail.',
  ORDER_ISSUE_PHOTO_REQUIRED:
    'Ajoutez une photo des produits pour que notre équipe puisse vérifier le problème.',
  ORDER_ISSUE_PHOTO_INVALID:
    'Cette photo est illisible. Utilisez une image JPEG, PNG ou WebP de moins de 8 Mo.',
  ORDER_ISSUE_DESCRIPTION_REQUIRED: 'Décrivez le problème en au moins {min} caractères.',
  PAYMENT_METHOD_UNSUPPORTED:
    'Ce moyen de paiement n’est pas disponible. Payez en espèces ou en ligne.',
  ONLINE_PAYMENT_UNAVAILABLE:
    'Le paiement en ligne n’est pas disponible pour le moment. Veuillez payer en espèces.',
  DELIVERY_UNAVAILABLE:
    'La livraison n’est pas disponible pour le moment. Vous pouvez toujours retirer votre commande.',
  ESTABLISHMENT_CREATE_FAILED: 'Impossible de créer l’établissement. Veuillez réessayer.',
  USER_LOAD_FAILED: 'Impossible de charger ce compte. Veuillez réessayer.',
  PROFILE_UPDATE_FAILED: 'Impossible de mettre à jour le profil. Veuillez réessayer.',
  LOCATION_UPDATE_FAILED: 'Impossible de mettre à jour la position. Veuillez réessayer.',
  USER_STATUS_UPDATE_FAILED: 'Impossible de modifier le statut du compte. Veuillez réessayer.',
  PHONE_VERIFICATION_FAILED: 'Impossible de vérifier votre numéro. Veuillez réessayer.',
  LOCATION_PREFERENCES_FAILED:
    'Impossible de charger ou d’enregistrer vos paramètres de localisation. Veuillez réessayer.',
  PRIVACY_REQUEST_FAILED:
    'Impossible d’enregistrer votre choix de confidentialité. Veuillez réessayer.',
  PRIVACY_EXPORT_FAILED: 'Impossible d’exporter vos données. Veuillez réessayer.',
  PRIVACY_DELETION_FAILED: 'Impossible de traiter la demande de suppression. Veuillez réessayer.',
  CHALLENGE_PRIZE_ALREADY_CLAIMED: 'Vous avez déjà réclamé votre prix pour ce défi.',
  SOCIAL_POST_LINK_INVALID:
    'Collez le lien de votre publication sur Instagram, Facebook, TikTok, YouTube, X ou LinkedIn.',
  SOCIAL_POST_TAGS_NOT_CONFIRMED:
    'Identifiez @toofreshtowaste et le commerce sur votre publication, puis cochez la case.',
  SOCIAL_POST_NOT_OPEN:
    'Ce panier ne peut plus être partagé. Partagez plutôt votre dernier panier.',
  SOCIAL_POST_ALREADY_SENT: 'Vous avez déjà envoyé un lien pour ce panier.',
  SOCIAL_POST_LINK_USED: 'Ce lien a déjà été envoyé. Envoyez le lien de votre propre publication.',
  SOCIAL_POST_NOT_FOUND: 'Ce lien de publication n’existe plus.',
  SOCIAL_POST_ALREADY_DECIDED: 'Cette publication a déjà été vérifiée.',
  SOCIAL_POST_ORDER_NOT_ELIGIBLE:
    'Cette commande a été remboursée ou annulée, sa publication ne peut donc pas rapporter de points. Refusez-la avec le motif « La commande a été annulée ou remboursée ».',
  SOCIAL_POST_ALREADY_PAID: 'Les points d’une publication sur cette commande ont déjà été ajoutés.',
  SOCIAL_POST_OWN_CLAIM:
    'Vous ne pouvez pas vérifier votre propre publication. Un autre modérateur la vérifiera.',
  SOCIAL_POST_KIND_NOT_ALLOWED:
    'Une photo ne peut pas être approuvée comme vidéo. Approuvez-la comme photo.',
  SOCIAL_POST_USER_INACTIVE:
    'Le compte de ce client n’est pas actif, sa publication ne peut donc pas rapporter de points pour le moment.',
  NOTIFICATION_COPY_LOCALE_MISSING:
    'Le texte {slot} est modifié dans certaines langues mais manque en {locale}. Écrivez-le dans chaque langue.',
  NOTIFICATION_COPY_EMPTY: 'Le texte {slot} en {locale} est vide.',
  NOTIFICATION_COPY_TOO_LONG:
    'Le texte {slot} en {locale} peut dépasser {max} caractères avec un nom de commerce long. Raccourcissez-le.',
  NOTIFICATION_COPY_LEAD_POSITION:
    'Dans le texte {slot} en {locale}, le commerce et le prix doivent figurer dans les {max} premiers caractères. Placez-les plus tôt.',
  NOTIFICATION_COPY_HIDDEN_CHARACTERS:
    'Le texte {slot} en {locale} contient des caractères invisibles. Saisissez-le à nouveau.',
  NOTIFICATION_COPY_TOKEN_NOT_ALLOWED: 'Le texte {slot} en {locale} ne peut pas utiliser {token}.',
  NOTIFICATION_COPY_TOKEN_REQUIRED: 'Le texte {slot} en {locale} doit contenir {token}.',
  NOTIFICATION_COPY_URGENCY_WORD:
    'Le texte {slot} en {locale} utilise « {word} ». Les mots d’urgence ne sont permis que dans le texte « peu de paniers restants ».',
  NOTIFICATION_COPY_FREE_WORD:
    'Le texte {slot} en {locale} utilise « {word} ». Les paniers sont vendus : ne laissez pas entendre qu’ils ne coûtent rien.',
  NOTIFICATION_COPY_CAPITALS:
    'Le texte {slot} en {locale} écrit « {word} » en majuscules. Écrivez-le en lettres normales.',
  NOTIFICATION_COPY_EMOJI:
    'Le texte {slot} en {locale} contient plus d’un emoji. Gardez-en un au plus.',
  NOTIFICATION_COPY_EXCLAMATION:
    'Le texte {slot} en {locale} contient plus d’un point d’exclamation. Gardez-en un au plus.',
  NOTIFICATION_COPY_LINK:
    'Le texte {slot} en {locale} contient un lien. La notification ouvre déjà l’offre : retirez-le.',
  NOTIFICATION_QUIET_HOURS_INVALID:
    'Les heures calmes doivent commencer entre {startMin} et {startMax} et finir entre {endMin} et {endMax}.',
  NOTIFICATION_QUIET_HOURS_TOO_SHORT: 'Les heures calmes doivent durer au moins {hours} heures.',
  NOTIFICATION_SETTINGS_UNAVAILABLE:
    'Les réglages des notifications sont momentanément illisibles. Réessayez dans un instant.',
  NOTIFICATION_CONSENT_CONSUMERS_ONLY: 'Seuls les comptes clients reçoivent ces notifications.',
  NOTIFICATION_SEND_NOT_FOUND: 'Cette notification est introuvable.',
  NOTIFICATION_STATS_RANGE_INVALID:
    'Choisissez un jour de début au plus tard le jour de fin, sur {maxDays} jours au maximum.',
};

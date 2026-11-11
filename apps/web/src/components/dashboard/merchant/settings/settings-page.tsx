'use client';

import { useState, useRef, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { motion } from 'framer-motion';
import { User, Shield, Monitor, Camera, Lock, LogOut, CircleAlert } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import Image from 'next/image';
import { toast } from 'sonner';
import {
  useProfile,
  useUpdateProfile,
  useUploadProfileImage,
  useChangePassword,
  useSignOutPending,
} from '@/hooks/use-settings';
import { TwoStepSection } from '@/components/dashboard/security/two-step-section';
import { SessionsList } from '@/components/dashboard/security/sessions-list';
import {
  ReauthSignOutForm,
  type SignOutTarget,
} from '@/components/dashboard/security/reauth-sign-out-form';
import { DeleteAccountDialog } from '@/components/dashboard/merchant/settings/delete-account-dialog';
import { meetsPasswordPolicy, PASSWORD_MIN_LENGTH } from '@/lib/password-policy';
import { SOCIAL_PROVIDER_NAMES, accountPasswordOf, socialProviderOf } from '@/lib/sign-in-provider';
import { SocialSignInNotice } from '@/components/dashboard/merchant/social-sign-in-notice';

// ─── Skeleton ───────────────────────────────────────────────────────────────

function SettingsSkeleton() {
  return (
    <div className='space-y-2xl'>
      <div className='glass rounded-2xl p-[24px] shadow-soft space-y-lg'>
        <Skeleton className='h-6 w-48' />
        <Skeleton className='h-4 w-64' />
        <div className='grid grid-cols-1 md:grid-cols-2 gap-lg pt-lg'>
          <Skeleton className='h-10 w-full' />
          <Skeleton className='h-10 w-full' />
          <Skeleton className='h-10 w-full' />
          <Skeleton className='h-10 w-full' />
        </div>
        <Skeleton className='h-10 w-32 mt-lg' />
      </div>
    </div>
  );
}

// ─── Error state ────────────────────────────────────────────────────────────

function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className='glass rounded-2xl p-[24px] shadow-soft'>
      <div className='flex flex-col items-center justify-center py-6xl gap-md text-center'>
        <CircleAlert className='size-12 text-muted-foreground' />
        <p className='text-sm text-muted-foreground'>{message}</p>
        {onRetry && (
          <Button variant='outline' size='sm' onClick={onRetry}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}

// ─── Profile Tab ────────────────────────────────────────────────────────────

function ProfileTab() {
  const t = useTranslations('dashboard.settings');
  const { data: profile, isLoading, isError, refetch } = useProfile();
  const updateProfile = useUpdateProfile();
  const uploadImage = useUploadProfileImage();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [initialized, setInitialized] = useState(false);

  if (profile && !initialized) {
    setFirstName(profile.firstName || '');
    setLastName(profile.lastName || '');
    setPhone(profile.phoneNumber || '');
    setInitialized(true);
  }

  if (isLoading) return <SettingsSkeleton />;
  if (isError || !profile) {
    return <ErrorState message={t('profile.error')} onRetry={() => void refetch()} />;
  }

  const profileImageUrl = profile.profileImage || profile.avatar || null;
  const socialProvider = socialProviderOf(profile.authProvider);
  const initials =
    `${(profile.firstName || '')[0] || ''}${(profile.lastName || '')[0] || ''}`.toUpperCase();

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    updateProfile.mutate(
      {
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
        ...(phone ? { phoneNumber: phone } : {}),
      },
      {
        onSuccess: () => toast.success(t('profile.saved')),
        onError: () => toast.error(t('profile.error')),
      },
    );
  }

  function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    uploadImage.mutate(file, {
      onSuccess: () => toast.success(t('profile.saved')),
      onError: () => toast.error(t('profile.error')),
    });
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
    >
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <h2 className='font-display text-xl text-primary-500 font-semibold'>
          {t('profile.title')}
        </h2>
        <p className='text-sm text-muted-foreground mt-xs'>{t('profile.subtitle')}</p>

        {/* Avatar section */}
        <div className='flex items-center gap-lg mt-2xl'>
          <div className='relative'>
            {profileImageUrl ? (
              <Image
                src={profileImageUrl}
                alt={t('profile.avatar')}
                width={64}
                height={64}
                className='size-16 rounded-xl object-cover ring-2 ring-primary-500/10'
              />
            ) : (
              <div className='size-16 rounded-xl bg-primary-500/10 flex items-center justify-center text-primary-500 font-semibold text-lg'>
                {initials}
              </div>
            )}
            <button
              type='button'
              onClick={() => fileInputRef.current?.click()}
              className='absolute -bottom-xs -end-xs size-7 rounded-full bg-primary-500 text-white flex items-center justify-center shadow-md hover:bg-primary-500/90 transition-colors'
            >
              <Camera className='size-3.5' />
            </button>
            <input
              ref={fileInputRef}
              type='file'
              accept='image/*'
              className='hidden'
              onChange={handleImageUpload}
            />
          </div>
          <div>
            <p className='text-sm font-medium'>
              {profile.firstName} {profile.lastName}
            </p>
            <p className='text-xs text-muted-foreground'>{profile.email}</p>
            {socialProvider && (
              <Badge variant='secondary' className='mt-xs text-xs'>
                {t('profile.authProvider', { provider: SOCIAL_PROVIDER_NAMES[socialProvider] })}
              </Badge>
            )}
          </div>
        </div>

        <Separator className='my-2xl' />

        {/* Profile form */}
        <form onSubmit={handleSubmit} className='space-y-lg'>
          <div className='grid grid-cols-1 md:grid-cols-2 gap-lg'>
            <div className='space-y-sm'>
              <Label htmlFor='firstName'>{t('profile.firstName')}</Label>
              <Input
                id='firstName'
                value={firstName}
                onChange={e => setFirstName(e.target.value)}
              />
            </div>
            <div className='space-y-sm'>
              <Label htmlFor='lastName'>{t('profile.lastName')}</Label>
              <Input id='lastName' value={lastName} onChange={e => setLastName(e.target.value)} />
            </div>
            <div className='space-y-sm'>
              <Label htmlFor='email'>{t('profile.email')}</Label>
              <Input id='email' value={profile.email} disabled className='bg-muted' />
            </div>
            <div className='space-y-sm'>
              <Label htmlFor='phone'>{t('profile.phone')}</Label>
              <Input id='phone' value={phone} onChange={e => setPhone(e.target.value)} type='tel' />
            </div>
          </div>

          <Button
            type='submit'
            disabled={updateProfile.isPending}
            className='bg-primary-500 hover:bg-primary-500/90 text-white'
          >
            {updateProfile.isPending ? t('profile.saving') : t('profile.save')}
          </Button>
        </form>
      </div>
    </motion.div>
  );
}

// ─── Security Tab ───────────────────────────────────────────────────────────

/** "Log out all devices": every session, this one too. */
const ALL_DEVICES: SignOutTarget = Object.freeze({ kind: 'all' });

function SecurityTab() {
  const t = useTranslations('dashboard.settings');
  const { data: profile, isLoading: profileLoading } = useProfile();
  const changePassword = useChangePassword();
  const signOutPending = useSignOutPending();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  /** "Log out all devices" asks who it is first, inline (as the Sessions tab does). */
  const [confirmingAll, setConfirmingAll] = useState(false);

  if (profileLoading) return <SettingsSkeleton />;

  const socialProvider = socialProviderOf(profile?.authProvider);
  const account = accountPasswordOf(profile);

  function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    if (!meetsPasswordPolicy(newPassword)) {
      toast.error(t('security.passwordRequirements', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error(t('security.passwordMismatch'));
      return;
    }
    changePassword.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: () => {
          toast.success(t('security.passwordChanged'));
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
        },
        onError: () => toast.error(t('security.passwordError')),
      },
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className='space-y-2xl'
    >
      {/* Password change section */}
      <div className='glass rounded-2xl p-[24px] shadow-soft'>
        <div className='flex items-center gap-md mb-xs'>
          <Lock className='size-5 text-primary-500' />
          <h2 className='font-display text-xl text-primary-500 font-semibold'>
            {t('security.changePassword')}
          </h2>
        </div>
        <p className='text-sm text-muted-foreground mb-2xl'>{t('security.subtitle')}</p>

        {socialProvider ? (
          <SocialSignInNotice provider={socialProvider} />
        ) : (
          <form onSubmit={handleChangePassword} className='space-y-lg max-w-md'>
            <div className='space-y-sm'>
              <Label htmlFor='currentPassword'>{t('security.currentPassword')}</Label>
              <Input
                id='currentPassword'
                type='password'
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                required
              />
            </div>
            <div className='space-y-sm'>
              <Label htmlFor='newPassword'>{t('security.newPassword')}</Label>
              <Input
                id='newPassword'
                type='password'
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                required
                minLength={PASSWORD_MIN_LENGTH}
              />
            </div>
            <div className='space-y-sm'>
              <Label htmlFor='confirmPassword'>{t('security.confirmPassword')}</Label>
              <Input
                id='confirmPassword'
                type='password'
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                required
                minLength={PASSWORD_MIN_LENGTH}
              />
            </div>
            <Button
              type='submit'
              disabled={changePassword.isPending}
              className='bg-primary-500 hover:bg-primary-500/90 text-white'
            >
              {changePassword.isPending ? t('profile.saving') : t('security.changePassword')}
            </Button>
          </form>
        )}
      </div>

      {/* Two-step verification: status, turn on / off, backup codes */}
      <div className='max-w-md'>
        <TwoStepSection />
      </div>

      {/* Danger zone */}
      <div className='rounded-2xl border border-destructive/20 bg-destructive/5 p-[24px]'>
        <h3 className='font-semibold text-destructive mb-lg'>{t('security.dangerZone')}</h3>
        <div className='space-y-lg'>
          {/* Log out all devices: asks who it is first, inline */}
          <div className='space-y-md'>
            <div className='flex items-center justify-between'>
              <div>
                <p className='text-sm font-medium'>{t('security.logoutAll')}</p>
                <p className='text-xs text-muted-foreground'>{t('security.logoutAllConfirm')}</p>
              </div>
              <Button
                variant='outline'
                size='sm'
                onClick={() => setConfirmingAll(true)}
                disabled={confirmingAll || signOutPending}
                className='border-destructive/30 text-destructive hover:bg-destructive/10'
              >
                <LogOut className='size-4 me-sm' />
                {t('security.logoutAll')}
              </Button>
            </div>
            {confirmingAll && (
              <ReauthSignOutForm
                target={ALL_DEVICES}
                account={account}
                onClose={() => setConfirmingAll(false)}
              />
            )}
          </div>

          <Separator />

          {/* Delete account */}
          <div className='flex items-center justify-between'>
            <div>
              <p className='text-sm font-medium text-destructive'>{t('security.deleteAccount')}</p>
              <p className='text-xs text-muted-foreground'>{t('security.deleteWarning')}</p>
            </div>
            <DeleteAccountDialog account={account} />
          </div>
        </div>
      </div>
    </motion.div>
  );
}

// ─── Main Settings Page ─────────────────────────────────────────────────────

export function SettingsPage() {
  const t = useTranslations('dashboard.settings');

  return (
    <div className='space-y-2xl'>
      {/* Header */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        <h1 className='font-display text-3xl md:text-4xl text-primary-500 font-bold'>
          {t('title')}
        </h1>
        <p className='text-sm text-muted-foreground mt-xs'>{t('subtitle')}</p>
      </motion.div>

      {/* Tabs */}
      <Tabs defaultValue='profile' className='w-full'>
        <TabsList className='glass shadow-soft mb-2xl'>
          <TabsTrigger value='profile' className='gap-sm'>
            <User className='size-4' />
            {t('tabs.profile')}
          </TabsTrigger>
          <TabsTrigger value='security' className='gap-sm'>
            <Shield className='size-4' />
            {t('tabs.security')}
          </TabsTrigger>
          <TabsTrigger value='sessions' className='gap-sm'>
            <Monitor className='size-4' />
            {t('tabs.sessions')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value='profile'>
          <ProfileTab />
        </TabsContent>
        <TabsContent value='security'>
          <SecurityTab />
        </TabsContent>
        <TabsContent value='sessions'>
          <SessionsList />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * The Dialog lives in `@foodwaste/ui`: one implementation for every screen,
 * so the two copies cannot drift (the shared one kept `right-4` and
 * `space-x-2`, which do not mirror in Arabic, after this one moved to logical
 * placement). Kept as a path so existing imports stay as they are.
 */
export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@foodwaste/ui';

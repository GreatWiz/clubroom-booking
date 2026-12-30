import type { BuildingSettings } from '@/lib/types';

export type PortalModuleId =
  | 'clubroom'
  | 'resources'
  | 'apartment'
  | 'register'
  | 'admin'
  | 'maintenance'
  | 'notices'
  | 'polls';

export interface PortalModuleDefinition {
  id: PortalModuleId;
  href: string;
  titleKey: string;
  descriptionKey: string;
  icon: 'calendar' | 'package' | 'building' | 'user-plus' | 'shield' | 'wrench' | 'megaphone' | 'vote';
  audience: 'public' | 'guest_only' | 'authenticated' | 'admin';
  comingSoon?: boolean;
  isEnabled: (settings: BuildingSettings) => boolean;
}

export const PORTAL_MODULES: PortalModuleDefinition[] = [
  {
    id: 'clubroom',
    href: '/clubroom',
    titleKey: 'hub.module.clubroom.title',
    descriptionKey: 'hub.module.clubroom.desc',
    icon: 'calendar',
    audience: 'public',
    isEnabled: () => true,
  },
  {
    id: 'resources',
    href: '/resources',
    titleKey: 'hub.module.resources.title',
    descriptionKey: 'hub.module.resources.desc',
    icon: 'package',
    audience: 'public',
    isEnabled: (s) => s.module_resources_enabled !== false,
  },
  {
    id: 'apartment',
    href: '/apartment',
    titleKey: 'hub.module.apartment.title',
    descriptionKey: 'hub.module.apartment.desc',
    icon: 'building',
    audience: 'authenticated',
    isEnabled: (s) => s.module_registry_enabled !== false,
  },
  {
    id: 'register',
    href: '/register',
    titleKey: 'hub.module.register.title',
    descriptionKey: 'hub.module.register.desc',
    icon: 'user-plus',
    audience: 'guest_only',
    isEnabled: (s) => s.module_registry_enabled !== false,
  },
  {
    id: 'admin',
    href: '/admin',
    titleKey: 'hub.module.admin.title',
    descriptionKey: 'hub.module.admin.desc',
    icon: 'shield',
    audience: 'admin',
    isEnabled: () => true,
  },
  {
    id: 'maintenance',
    href: '/maintenance',
    titleKey: 'hub.module.maintenance.title',
    descriptionKey: 'hub.module.maintenance.desc',
    icon: 'wrench',
    audience: 'authenticated',
    comingSoon: true,
    isEnabled: (s) => Boolean(s.module_maintenance_enabled),
  },
  {
    id: 'notices',
    href: '/notices',
    titleKey: 'hub.module.notices.title',
    descriptionKey: 'hub.module.notices.desc',
    icon: 'megaphone',
    audience: 'public',
    comingSoon: true,
    isEnabled: (s) => Boolean(s.module_notices_enabled),
  },
  {
    id: 'polls',
    href: '/polls',
    titleKey: 'hub.module.polls.title',
    descriptionKey: 'hub.module.polls.desc',
    icon: 'vote',
    audience: 'authenticated',
    comingSoon: true,
    isEnabled: (s) => Boolean(s.module_polls_enabled),
  },
];

export function getVisiblePortalModules(
  settings: BuildingSettings,
  viewer: { authenticated: boolean; isAdmin: boolean }
): PortalModuleDefinition[] {
  return PORTAL_MODULES.filter((mod) => {
    if (!mod.isEnabled(settings)) return false;
    if (mod.audience === 'public') return true;
    if (mod.audience === 'guest_only') return !viewer.authenticated;
    if (mod.audience === 'authenticated') return viewer.authenticated;
    if (mod.audience === 'admin') return viewer.authenticated && viewer.isAdmin;
    return false;
  });
}

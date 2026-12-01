// The weather's icons in the home (the header's block and the forecast sheet): the icon names the server sends
// (weatherIconName, src/services/weather/weather-icons.tsx) as lucide icons, and the warnings' own. A name this build does
// not know is a cloud (UNKNOWN_WEATHER_ICON). Client-safe (it imports nothing from src/services).

import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudRainWind, CloudSnow, CloudSun, Flame, Moon, Snowflake, Sun, Wind, type LucideIcon } from 'lucide-react';
import type { HomeWeatherWarning } from '@/src/lib/calendar-view/home-weather';

/**
 * The map has no prototype, so a name from a malformed answer ("constructor", "toString") is not a key: it falls back to
 * UNKNOWN_WEATHER_ICON instead of handing React an Object to render.
 */
export const WEATHER_ICONS: Record<string, LucideIcon> = Object.assign(Object.create(null) as Record<string, LucideIcon>, {
  sun: Sun,
  cloudSun: CloudSun,
  cloudFog: CloudFog,
  cloudDrizzle: CloudDrizzle,
  cloudRain: CloudRain,
  cloudSnow: CloudSnow,
  cloudRainWind: CloudRainWind,
  snowflake: Snowflake,
  cloudLightning: CloudLightning,
  flame: Flame,
  moon: Moon,
  cloudMoon: CloudMoon,
});

/** The icon for a name this build does not know: `WEATHER_ICONS[name] ?? UNKNOWN_WEATHER_ICON` (a lookup, not a call, so React's lint sees no component made in render). */
export const UNKNOWN_WEATHER_ICON: LucideIcon = Cloud;

/** A warning's icon: the flame for a sharav (the infographic's too), the wind for a dust storm. */
export const WARNING_ICONS: Record<HomeWeatherWarning['kind'], LucideIcon> = {
  sharav: Flame,
  dust: Wind,
};

import { googleIdentityScopes } from "../googleads/scopes.ts";

const googleCalendarReadonlyScope = "https://www.googleapis.com/auth/calendar.readonly";
const googleCalendarEventsScope = "https://www.googleapis.com/auth/calendar.events";
const googleCalendarCalendarsScope = "https://www.googleapis.com/auth/calendar.calendars";
const googleCalendarCalendarListScope = "https://www.googleapis.com/auth/calendar.calendarlist";
const googleCalendarSettingsReadonlyScope = "https://www.googleapis.com/auth/calendar.settings.readonly";
const googleCalendarAclsScope = "https://www.googleapis.com/auth/calendar.acls";
const googleCalendarAclsReadonlyScope = "https://www.googleapis.com/auth/calendar.acls.readonly";

export const googlecalendarReadScopes: string[] = [googleCalendarReadonlyScope];
export const googlecalendarEventsWriteScopes: string[] = [googleCalendarEventsScope];
export const googlecalendarCalendarsWriteScopes: string[] = [
  googleCalendarCalendarsScope,
  googleCalendarCalendarListScope,
];
export const googlecalendarSettingsReadScopes: string[] = [googleCalendarSettingsReadonlyScope];
export const googlecalendarAclReadScopes: string[] = [googleCalendarAclsReadonlyScope];
export const googlecalendarAclWriteScopes: string[] = [googleCalendarAclsScope];
export const googlecalendarOAuthScopes: string[] = [
  googleCalendarReadonlyScope,
  googleCalendarEventsScope,
  googleCalendarCalendarsScope,
  googleCalendarCalendarListScope,
  googleCalendarSettingsReadonlyScope,
  googleCalendarAclsScope,
  googleCalendarAclsReadonlyScope,
  ...googleIdentityScopes,
];

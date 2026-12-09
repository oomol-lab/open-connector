const microsoftTeamsProviderScopes = {
  userRead: "User.Read",
  teamReadBasicAll: "Team.ReadBasic.All",
  channelReadBasicAll: "Channel.ReadBasic.All",
  channelMessageReadAll: "ChannelMessage.Read.All",
  channelMessageSend: "ChannelMessage.Send",
  chatRead: "Chat.Read",
  chatMessageSend: "ChatMessage.Send",
  offlineAccess: "offline_access",
  calendarsRead: "Calendars.Read",
  onlineMeetingsRead: "OnlineMeetings.Read",
  onlineMeetingTranscriptReadAll: "OnlineMeetingTranscript.Read.All",
  onlineMeetingAiInsightReadAll: "OnlineMeetingAiInsight.Read.All",
};

export const microsoftTeamsProfileScopes: string[] = [microsoftTeamsProviderScopes.userRead];
// Added to every authorization request, including one whose requestedScopes replace the defaults: User.Read for
// the identity probe and offline_access for token renewal.
export const microsoftTeamsRequiredScopes: string[] = [
  microsoftTeamsProviderScopes.userRead,
  microsoftTeamsProviderScopes.offlineAccess,
];
export const microsoftTeamsTeamScopes: string[] = [microsoftTeamsProviderScopes.teamReadBasicAll];
export const microsoftTeamsChannelScopes: string[] = [microsoftTeamsProviderScopes.channelReadBasicAll];
export const microsoftTeamsChannelMessageReadScopes: string[] = [microsoftTeamsProviderScopes.channelMessageReadAll];
export const microsoftTeamsChannelMessageSendScopes: string[] = [microsoftTeamsProviderScopes.channelMessageSend];
export const microsoftTeamsChatReadScopes: string[] = [microsoftTeamsProviderScopes.chatRead];
export const microsoftTeamsChatMessageSendScopes: string[] = [microsoftTeamsProviderScopes.chatMessageSend];
export const microsoftTeamsOAuthScopes: string[] = [
  microsoftTeamsProviderScopes.userRead,
  microsoftTeamsProviderScopes.teamReadBasicAll,
  microsoftTeamsProviderScopes.channelReadBasicAll,
  microsoftTeamsProviderScopes.channelMessageReadAll,
  microsoftTeamsProviderScopes.channelMessageSend,
  microsoftTeamsProviderScopes.chatRead,
  microsoftTeamsProviderScopes.chatMessageSend,
  microsoftTeamsProviderScopes.offlineAccess,
];

// Meeting-record permissions stay out of the default scopes so existing connections and tenant consent are
// unchanged; request them explicitly. OnlineMeetingTranscript.Read.All and OnlineMeetingAiInsight.Read.All
// need tenant administrator consent.
export const microsoftTeamsCalendarReadScopes: string[] = [microsoftTeamsProviderScopes.calendarsRead];
export const microsoftTeamsOnlineMeetingReadScopes: string[] = [microsoftTeamsProviderScopes.onlineMeetingsRead];
export const microsoftTeamsTranscriptReadScopes: string[] = [
  microsoftTeamsProviderScopes.onlineMeetingTranscriptReadAll,
];
export const microsoftTeamsAiInsightReadScopes: string[] = [microsoftTeamsProviderScopes.onlineMeetingAiInsightReadAll];

import {
  ERROR_CODES,
  isApiFailure,
  type ApiResponse,
  type LinkSolanaWalletInput,
  type MySolanaWallet,
  type SolanaWalletChallenge,
  type ArtistDetail,
  type CommentDto,
  type CreateRewardPoolInput,
  type EventLeaderboards,
  type EventRecap,
  type HeartbeatInput,
  type RewardPoolDetail,
  type RewardPoolDto,
  type StartWatchInput,
  type WatchSessionDto,
  type CreateCheckoutInput,
  type EarningsSummary,
  type PaymentDto,
  type PaymentsConfig,
  type PricingInput,
  type CreateCommentInput,
  type CreatePostInput,
  type FeedTab,
  type MediaType,
  type NotificationDto,
  type PostDto,
  type PresignPostMediaInput,
  type PresignedPostMedia,
  type PublicProfile,
  type ReportInput,
  type ArtistProfileInput,
  type ArtistSummary,
  type AuthSession,
  type AuthUser,
  type CreateEventInput,
  type EventImportDraft,
  type ImportEventRequest,
  type CreatorProfileInput,
  type EventDetail,
  type EventSummary,
  type Genre,
  type MyProfile,
  type OrganizerProfileInput,
  type Paginated,
  type PresignUploadInput,
  type PresignedUpload,
  type ReviewEventInput,
  type SetLineupInput,
  type SetRolesInput,
  type SetScheduleInput,
  type UpdateEventInput,
  type UpdateMeInput,
  type ForgotPasswordInput,
  type Health,
  type ResetPasswordInput,
  type SignInInput,
  type SignUpInput,
  type ArcLink,
  type ArkivProofDto,
  type HumanStatus,
  type WorldIdContext,
  type MyWallet,
  type EnsLookup,
  type EnsStatus,
  type MyEnsName,
  type CreatePredictionInput,
  type PickLinkInput,
  type PredictionDto,
  type PredictionSuggestions,
} from '@muso/shared';

/** Error thrown for any non-2xx response or network failure. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** True when the failed request carried an access token. */
  authenticated = false;

  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  /** Returns the current access token, if signed in. */
  getAccessToken?: () => string | null | undefined | Promise<string | null | undefined>;
  /**
   * Called once when an authenticated request gets a 401. Return true if the session was
   * refreshed; the request is then retried once with the new token.
   */
  onUnauthorized?: () => Promise<boolean>;
  /** Request timeout in ms (default 15s). */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Overrides the client-wide timeout for slow endpoints. */
  timeoutMs?: number;
}

export function createApiClient(opts: ApiClientOptions) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');

  async function request<T>(method: HttpMethod, path: string, ro: RequestOptions = {}): Promise<T> {
    try {
      return await send<T>(method, path, ro);
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 401 &&
        err.authenticated &&
        opts.onUnauthorized
      ) {
        if (await opts.onUnauthorized()) return send<T>(method, path, ro);
      }
      throw err;
    }
  }

  async function send<T>(method: HttpMethod, path: string, ro: RequestOptions): Promise<T> {
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(ro.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }

    const headers: Record<string, string> = { Accept: 'application/json', ...ro.headers };
    if (ro.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = await opts.getAccessToken?.();
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ro.timeoutMs ?? opts.timeoutMs ?? 15_000);
    ro.signal?.addEventListener('abort', () => controller.abort());

    let res: Response;
    try {
      res = await fetchImpl(url.toString(), {
        method,
        headers,
        body: ro.body === undefined ? undefined : JSON.stringify(ro.body),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ApiError(
        'NETWORK_ERROR',
        'Could not reach the server. Check your connection.',
        0,
        err,
      );
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 204) return undefined as T;

    let json: ApiResponse<T> | undefined;
    try {
      json = (await res.json()) as ApiResponse<T>;
    } catch {
      json = undefined;
    }

    if (json && isApiFailure(json)) {
      const e = new ApiError(json.error.code, json.error.message, res.status, json.error.details);
      e.authenticated = !!token;
      throw e;
    }
    if (!res.ok || !json) {
      throw new ApiError(ERROR_CODES.INTERNAL, `Unexpected response (${res.status})`, res.status);
    }
    return json.data;
  }

  return {
    request,
    health: {
      get: (signal?: AbortSignal) => request<Health>('GET', '/health', { signal }),
    },
    auth: {
      signUp: (body: SignUpInput) => request<AuthSession>('POST', '/auth/sign-up', { body }),
      signIn: (body: SignInInput) => request<AuthSession>('POST', '/auth/sign-in', { body }),
      refresh: (refreshToken: string) =>
        request<AuthSession>('POST', '/auth/refresh', { body: { refreshToken } }),
      signOut: (refreshToken: string) =>
        request<void>('POST', '/auth/sign-out', { body: { refreshToken } }),
      me: () => request<AuthUser>('GET', '/auth/me'),
      verifyEmail: (code: string) =>
        request<AuthUser>('POST', '/auth/verify-email', { body: { code } }),
      resendVerification: () => request<void>('POST', '/auth/verify-email/resend'),
      forgotPassword: (body: ForgotPasswordInput) =>
        request<void>('POST', '/auth/password/forgot', { body }),
      resetPassword: (body: ResetPasswordInput) =>
        request<void>('POST', '/auth/password/reset', { body }),
    },
    me: {
      get: () => request<MyProfile>('GET', '/me'),
      update: (body: UpdateMeInput) => request<MyProfile>('PATCH', '/me', { body }),
      setRoles: (body: SetRolesInput) => request<MyProfile>('PUT', '/me/roles', { body }),
      saveArtist: (body: ArtistProfileInput) =>
        request<MyProfile>('PUT', '/me/artist-profile', { body }),
      saveCreator: (body: CreatorProfileInput) =>
        request<MyProfile>('PUT', '/me/creator-profile', { body }),
      saveOrganizer: (body: OrganizerProfileInput) =>
        request<MyProfile>('PUT', '/me/organizer-profile', { body }),
      completeOnboarding: () => request<MyProfile>('POST', '/me/onboarding/complete'),
      setInterests: (genreIds: string[]) =>
        request<MyProfile>('PUT', '/me/interests', { body: { genreIds } }),
    },
    uploads: {
      presign: (body: PresignUploadInput) =>
        request<PresignedUpload>('POST', '/uploads/presign', { body }),
    },
    genres: {
      list: () => request<Genre[]>('GET', '/genres'),
    },
    artists: {
      search: (q?: string, limit = 20) =>
        request<ArtistSummary[]>('GET', '/artists', { query: { q, limit } }),
      get: (id: string) => request<ArtistDetail>('GET', `/artists/${id}`),
    },
    events: {
      list: (query: {
        when?: 'upcoming' | 'live' | 'past';
        city?: string;
        q?: string;
        cursor?: string;
        limit?: number;
      }) => request<Paginated<EventSummary>>('GET', '/events', { query }),
      mine: () => request<EventSummary[]>('GET', '/events/mine'),
      following: () => request<EventSummary[]>('GET', '/events/following'),
      get: (id: string) => request<EventDetail>('GET', `/events/${id}`),
      create: (body: CreateEventInput) => request<EventDetail>('POST', '/events', { body }),
      /** Reads an event page (via Firecrawl) into an unsaved draft. Scraping can take ~30 s. */
      importFromLink: (body: ImportEventRequest) =>
        request<EventImportDraft>('POST', '/events/import', { body, timeoutMs: 60_000 }),
      update: (id: string, body: UpdateEventInput) =>
        request<EventDetail>('PATCH', `/events/${id}`, { body }),
      cancel: (id: string) => request<EventDetail>('POST', `/events/${id}/cancel`),
      setLineup: (id: string, body: SetLineupInput) =>
        request<EventDetail>('PUT', `/events/${id}/lineup`, { body }),
      setSchedule: (id: string, body: SetScheduleInput) =>
        request<EventDetail>('PUT', `/events/${id}/schedule`, { body }),
      follow: (id: string) => request<EventDetail>('PUT', `/events/${id}/follow`),
      unfollow: (id: string) => request<EventDetail>('DELETE', `/events/${id}/follow`),
      /** Spoken recap (ElevenLabs). Public; generated on first request once the event is live. */
      recap: (id: string) => request<EventRecap>('GET', `/events/${id}/recap`),
      /** Organizer or admin: (re)generate the recap now. */
      generateRecap: (id: string) => request<EventRecap>('POST', `/events/${id}/recap`),
    },
    feed: (tab: FeedTab, cursor?: string, limit = 10) =>
      request<Paginated<PostDto>>('GET', '/feed', { query: { tab, cursor, limit } }),
    posts: {
      presign: (body: PresignPostMediaInput) =>
        request<PresignedPostMedia>('POST', '/posts/uploads/presign', { body }),
      create: (body: CreatePostInput) => request<PostDto>('POST', '/posts', { body }),
      get: (id: string) => request<PostDto>('GET', `/posts/${id}`),
      remove: (id: string) => request<void>('DELETE', `/posts/${id}`),
      mine: () => request<PostDto[]>('GET', '/posts/mine'),
      saved: (cursor?: string) =>
        request<Paginated<PostDto>>('GET', '/posts/saved', { query: { cursor } }),
      like: (id: string, on: boolean) =>
        request<PostDto>(on ? 'PUT' : 'DELETE', `/posts/${id}/like`),
      save: (id: string, on: boolean) =>
        request<PostDto>(on ? 'PUT' : 'DELETE', `/posts/${id}/save`),
      byEvent: (eventId: string, cursor?: string, type?: MediaType) =>
        request<Paginated<PostDto>>('GET', `/events/${eventId}/posts`, {
          query: { cursor, type, limit: 30 },
        }),
      byArtist: (artistId: string, cursor?: string) =>
        request<Paginated<PostDto>>('GET', `/artists/${artistId}/posts`, {
          query: { cursor, limit: 30 },
        }),
      byUser: (userId: string, cursor?: string) =>
        request<Paginated<PostDto>>('GET', `/users/${userId}/posts`, {
          query: { cursor, limit: 30 },
        }),
      byHashtag: (tag: string, cursor?: string) =>
        request<Paginated<PostDto>>('GET', `/hashtags/${encodeURIComponent(tag)}/posts`, {
          query: { cursor, limit: 30 },
        }),
    },
    comments: {
      list: (postId: string, parentId?: string, cursor?: string) =>
        request<Paginated<CommentDto>>('GET', `/posts/${postId}/comments`, {
          query: { parentId, cursor, limit: 30 },
        }),
      create: (postId: string, body: CreateCommentInput) =>
        request<CommentDto>('POST', `/posts/${postId}/comments`, { body }),
      remove: (id: string) => request<void>('DELETE', `/comments/${id}`),
    },
    users: {
      get: (handle: string) =>
        request<PublicProfile>('GET', `/users/${encodeURIComponent(handle)}`),
      follow: (id: string, on: boolean) =>
        request<PublicProfile>(on ? 'PUT' : 'DELETE', `/users/${id}/follow`),
      block: (id: string, on: boolean) =>
        request<PublicProfile>(on ? 'PUT' : 'DELETE', `/users/${id}/block`),
    },
    notifications: {
      list: (cursor?: string) =>
        request<Paginated<NotificationDto>>('GET', '/notifications', { query: { cursor } }),
      unreadCount: () => request<{ count: number }>('GET', '/notifications/unread-count'),
      markRead: (ids?: string[]) => request<void>('POST', '/notifications/read', { body: { ids } }),
    },
    payments: {
      checkout: (body: CreateCheckoutInput) =>
        request<PaymentDto>('POST', '/payments/checkout', { body }),
      verify: (id: string) => request<PaymentDto>('POST', `/payments/${id}/verify`),
      get: (id: string) => request<PaymentDto>('GET', `/payments/${id}`),
      mine: (cursor?: string) =>
        request<Paginated<PaymentDto>>('GET', '/payments', { query: { cursor } }),
      library: () => request<PostDto[]>('GET', '/library'),
      earnings: () => request<EarningsSummary>('GET', '/earnings'),
      config: () => request<PaymentsConfig>('GET', '/payments/config'),
      setPricing: (postId: string, body: PricingInput) =>
        request<PostDto>('PATCH', `/posts/${postId}/pricing`, { body }),
      download: (postId: string) => request<{ url: string }>('GET', `/posts/${postId}/download`),
    },
    arkiv: {
      /** A pool's public attention report, read live from Arkiv. */
      proof: (poolId: string) => request<ArkivProofDto>('GET', `/reward-pools/${poolId}/arkiv`),
    },
    human: {
      status: () => request<HumanStatus>('GET', '/me/human'),
      /** Server-signed IDKit request context (World ID). */
      context: () => request<WorldIdContext>('POST', '/me/human/context'),
      /** Forward the IDKit result unchanged; the server verifies it with World. */
      verify: (result: unknown) =>
        request<HumanStatus>('POST', '/me/human/verify', { body: { result } }),
    },
    predictions: {
      forEvent: (eventId: string) =>
        request<PredictionDto[]>('GET', `/events/${eventId}/predictions`),
      suggestions: (eventId: string) =>
        request<PredictionSuggestions>('GET', `/events/${eventId}/predictions/suggestions`),
      create: (eventId: string, body: CreatePredictionInput) =>
        request<PredictionDto>('POST', `/events/${eventId}/predictions`, { body }),
      get: (id: string) => request<PredictionDto>('GET', `/predictions/${id}`),
      /** Signed link to MUSO's wallet page, where the fan stakes test USDC on their pick. */
      pickLink: (id: string, body: PickLinkInput) =>
        request<ArcLink>('POST', `/predictions/${id}/pick-link`, { body }),
      settle: (id: string, option: number) =>
        request<PredictionDto>('POST', `/predictions/${id}/settle`, { body: { option } }),
      cancel: (id: string) => request<PredictionDto>('POST', `/predictions/${id}/cancel`),
    },
    ens: {
      status: () => request<EnsStatus>('GET', '/ens/status'),
      /** The signed-in creator's MUSO subname (e.g. `shiv-beats.muso.eth`) and its records. */
      me: () => request<MyEnsName>('GET', '/me/ens'),
      /** Name → address (MUSO subnames and any ENS name). */
      resolve: (name: string) => request<EnsLookup>('GET', '/ens/resolve', { query: { name } }),
      /** Address → name (MUSO subname first, then the address's ENS primary name). */
      reverse: (address: string) => request<EnsLookup>('GET', `/ens/reverse/${address}`),
    },
    arc: {
      wallet: () => request<MyWallet>('GET', '/me/wallet'),
      unlinkWallet: () => request<void>('DELETE', '/me/wallet'),
      /** Signed link to MUSO's wallet page (connect + verify a payout wallet). */
      walletLink: (returnUrl: string) =>
        request<ArcLink>('POST', '/me/wallet/connect-link', { body: { returnUrl } }),
      /** Signed link to MUSO's wallet page (fund this pool with USDC on Arc). */
      fundLink: (poolId: string, returnUrl: string) =>
        request<ArcLink>('POST', `/reward-pools/${poolId}/arc/fund-link`, { body: { returnUrl } }),
      /** Signed link to MUSO's wallet page (pay this unlock or tip in USDC, wallet to wallet). */
      payLink: (paymentId: string, returnUrl: string) =>
        request<ArcLink>('POST', `/payments/${paymentId}/arc/pay-link`, { body: { returnUrl } }),
      /** Back from the wallet: finds the USDC transfer on Arc if the page didn't report it. */
      payCheck: (paymentId: string) =>
        request<PaymentDto>('POST', `/payments/${paymentId}/arc/check`),
    },
    /** Solana payout wallet, verified by signing a one-time challenge (Mobile Wallet Adapter). */
    solanaWallet: {
      get: () => request<MySolanaWallet>('GET', '/me/solana-wallet'),
      challenge: () => request<SolanaWalletChallenge>('POST', '/me/solana-wallet/challenge'),
      link: (body: LinkSolanaWalletInput) =>
        request<MySolanaWallet>('POST', '/me/solana-wallet', { body }),
      unlink: () => request<void>('DELETE', '/me/solana-wallet'),
    },
    rewards: {
      create: (body: CreateRewardPoolInput) =>
        request<RewardPoolDetail>('POST', '/reward-pools', { body }),
      get: (id: string) => request<RewardPoolDetail>('GET', `/reward-pools/${id}`),
      cancel: (id: string) => request<RewardPoolDetail>('POST', `/reward-pools/${id}/cancel`),
      forEvent: (eventId: string) =>
        request<RewardPoolDto[]>('GET', `/events/${eventId}/reward-pools`),
      leaderboards: (eventId: string) =>
        request<EventLeaderboards>('GET', `/events/${eventId}/leaderboards`),
    },
    watch: {
      start: (body: StartWatchInput) =>
        request<WatchSessionDto>('POST', '/watch/sessions', { body }),
      heartbeat: (sessionId: string, body: HeartbeatInput) =>
        request<{ status: string }>('POST', `/watch/sessions/${sessionId}/heartbeat`, { body }),
      end: (sessionId: string) => request<void>('POST', `/watch/sessions/${sessionId}/end`),
    },
    reports: {
      create: (body: ReportInput) => request<{ ok: true }>('POST', '/reports', { body }),
    },
    admin: {
      pendingEvents: () => request<EventSummary[]>('GET', '/admin/events/pending'),
      reviewEvent: (id: string, body: ReviewEventInput) =>
        request<EventDetail>('POST', `/admin/events/${id}/review`, { body }),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

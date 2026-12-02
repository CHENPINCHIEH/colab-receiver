const context = cast.framework.CastReceiverContext.getInstance();
const playerManager = context.getPlayerManager();

// =============================================================================
// 1. 常數與 Debug Logger 設定
// =============================================================================
const SAMPLE_URL = 'https://storage.googleapis.com/cpe-sample-media/content.json';
const DEFAULT_FALLBACK_MPD = 'https://storage.googleapis.com/shaka-demo-assets/angel-one/dash.mpd';
const StreamType = {
  DASH: 'application/dash+xml',
  HLS: 'application/x-mpegurl'
};
const TEST_STREAM_TYPE = StreamType.DASH;

// 切換測試模式：true = 套用 Workaround；false = 重現 b/589121499 Bug
const ENABLE_WORKAROUND = true;

const castDebugLogger = cast.debug.CastDebugLogger.getInstance();
const LOG_TAG = 'MyAPP.LOG';

castDebugLogger.setEnabled(true);
castDebugLogger.showDebugLogs(true);

castDebugLogger.loggerLevelByEvents = {
  'cast.framework.events.category.CORE': cast.framework.LoggerLevel.INFO,
  'cast.framework.events.EventType.MEDIA_STATUS': cast.framework.LoggerLevel.DEBUG
};

castDebugLogger.loggerLevelByTags = {
  [LOG_TAG]: cast.framework.LoggerLevel.DEBUG
};

async function makeRequest(method, url) {
  try {
    const response = await fetch(url, { method });
    if (!response.ok) {
      throw { status: response.status, statusText: response.statusText };
    }
    return await response.json();
  } catch (error) {
    castDebugLogger.error(LOG_TAG, 'makeRequest failed:', error);
    if (error.status !== undefined) throw error;
    throw { status: 0, statusText: error.message || 'Unknown error' };
  }
}

// =============================================================================
// 2. LOAD 攔截器
// =============================================================================
playerManager.setMessageInterceptor(
  cast.framework.messages.MessageType.LOAD,
  async (request) => {
    castDebugLogger.info(LOG_TAG, 'Intercepting LOAD request');
    castDebugLogger.info(LOG_TAG, '== [Cast SDK Version] == ' + cast.framework.VERSION);

    if (!request.media) {
      request.media = {};
    }

    try {
      if (request.media.contentId && !request.media.contentId.startsWith('http')) {
        const data = await makeRequest('GET', SAMPLE_URL);
        const item = data[request.media.contentId];

        if (item) {
          request.media.contentType = TEST_STREAM_TYPE;
          if (TEST_STREAM_TYPE === StreamType.DASH) {
            request.media.contentUrl = item.stream.dash;
          } else if (TEST_STREAM_TYPE === StreamType.HLS) {
            request.media.contentUrl = item.stream.hls;
            request.media.hlsSegmentFormat = cast.framework.messages.HlsSegmentFormat.FMP4;
            request.media.hlsVideoSegmentFormat = cast.framework.messages.HlsVideoSegmentFormat.FMP4;
          }

          const metadata = new cast.framework.messages.GenericMediaMetadata();
          metadata.title = item.title;
          metadata.subtitle = item.author;
          request.media.metadata = metadata;
        }
      }
    } catch (err) {
      castDebugLogger.warn(LOG_TAG, 'Lookup in content.json failed or bypassed.');
    }

    if (!request.media.contentUrl) {
      request.media.contentUrl = request.media.contentId && request.media.contentId.startsWith('http')
        ? request.media.contentId
        : DEFAULT_FALLBACK_MPD;
      request.media.contentType = StreamType.DASH;
    }

    castDebugLogger.warn(LOG_TAG, 'Playable URL: ' + request.media.contentUrl);

    // -------------------------------------------------------------------------
    // 宣告 Pre-roll Break（設為 10s，保留 50s 正片可供測試）
    // -------------------------------------------------------------------------
    const requestedStartTime = request.currentTime || 0;
    const preRollDuration = 10;
    castDebugLogger.warn(LOG_TAG, `[TEST] Requested currentTime: ${requestedStartTime}s`);

    // 先宣告 BreakClip，避免 TDZ ReferenceError
    const clip = new cast.framework.messages.BreakClip('repro_ad_clip_1');
    clip.duration = preRollDuration;

    const preRollBreak = new cast.framework.messages.Break(
      'repro_pre_roll_break_1',
      ['repro_ad_clip_1'],
      0
    );
    preRollBreak.duration = preRollDuration;
    preRollBreak.isEmbedded = true;

    if (ENABLE_WORKAROUND && requestedStartTime > 0) {
      // [Workaround] 不註冊已看過的 pre-roll，避免觸發 EmbeddedPlayer 的 skip seek
      // 若真實串流開頭含 10s 廣告 Period，應加上：request.currentTime = requestedStartTime + preRollDuration;
      castDebugLogger.info(
        LOG_TAG,
        `[WORKAROUND] Bypass pre-roll registration for currentTime=${requestedStartTime}s`
      );
      request.media.breaks = [];
      request.media.breakClips = [];
    } else {
      if (requestedStartTime > 0) {
        castDebugLogger.warn(
          LOG_TAG,
          `[REPRO] Marking break as isWatched = true for currentTime=${requestedStartTime}s`
        );
        preRollBreak.isWatched = true;
      }
      request.media.breaks = [preRollBreak];
      request.media.breakClips = [clip];
    }

    return request;
  }
);

// =============================================================================
// 3. 監聽 MEDIA_STATUS 驗證第一個 PLAYING 的時間點
// =============================================================================
let hasLoggedFirstPlaying = false;
playerManager.addEventListener(
  cast.framework.events.EventType.MEDIA_STATUS,
  (event) => {
    const status = event.mediaStatus;
    if (status && status.playerState === 'PLAYING') {
      if (!hasLoggedFirstPlaying) {
        hasLoggedFirstPlaying = true;
        if (status.currentTime === 0) {
          castDebugLogger.error(
            LOG_TAG,
            `[BUG TRIGGERED] First PLAYING streamPosition: ${status.currentTime}s`
          );
        } else {
          castDebugLogger.info(
            LOG_TAG,
            `[PLAYING OK] First PLAYING streamPosition: ${status.currentTime}s`
          );
        }
      }
    } else if (status && status.playerState === 'IDLE') {
      hasLoggedFirstPlaying = false;
    }
  }
);

// =============================================================================
// 4. Smart Display 觸控 UI 控制
// =============================================================================
const touchControls = cast.framework.ui.Controls.getInstance();
const playerData = new cast.framework.ui.PlayerData();
const playerDataBinder = new cast.framework.ui.PlayerDataBinder(playerData);

let browseItems = [];
(async () => {
  try {
    const data = await makeRequest('GET', SAMPLE_URL);
    Object.entries(data).forEach(([key, value]) => {
      const item = new cast.framework.ui.BrowseItem();
      item.entity = key;
      item.title = value.title;
      item.subtitle = value.description;
      item.image = new cast.framework.messages.Image(value.poster);
      item.imageType = cast.framework.ui.BrowseImageType.MOVIE;
      browseItems.push(item);
    });
  } catch (error) {
    castDebugLogger.error(LOG_TAG, 'Failed to get browse items:', error);
  }
})();

const browseContent = new cast.framework.ui.BrowseContent();
browseContent.title = 'Up Next';
browseContent.items = browseItems;
browseContent.targetAspectRatio = cast.framework.ui.BrowseImageAspectRatio.LANDSCAPE_16_TO_9;

playerDataBinder.addEventListener(
  cast.framework.ui.PlayerDataEventType.MEDIA_CHANGED,
  (e) => {
    if (!e.value) return;

    touchControls.setBrowseContent(browseContent);
    touchControls.clearDefaultSlotAssignments();
    touchControls.assignButton(
      cast.framework.ui.ControlsSlot.SLOT_PRIMARY_1,
      cast.framework.ui.ControlsButton.SEEK_BACKWARD_30
    );
  }
);

// =============================================================================
// 5. 啟動 Receiver
// =============================================================================
context.start();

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

const castDebugLogger = cast.debug.CastDebugLogger.getInstance();
const LOG_TAG = 'MyAPP.LOG';

castDebugLogger.setEnabled(true);
castDebugLogger.showDebugLogs(true); // 在畫面左上角顯示 Debug Overlay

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
      throw {
        status: response.status,
        statusText: response.statusText
      };
    }
    return await response.json();
  } catch (error) {
    castDebugLogger.error(LOG_TAG, 'makeRequest failed:', error);
    if (error.status !== undefined) {
      throw error;
    }
    throw {
      status: 0,
      statusText: error.message || 'Unknown error'
    };
  }
}

// =============================================================================
// 2. LOAD 攔截器 (注入重現 b/589121499 的關鍵邏輯)
// =============================================================================
playerManager.setMessageInterceptor(
  cast.framework.messages.MessageType.LOAD,
  async (request) => {
    castDebugLogger.info(LOG_TAG, 'Intercepting LOAD request');
    castDebugLogger.info(LOG_TAG, '== [Cast SDK Version] == ' + cast.framework.VERSION);

    if (!request.media) {
      request.media = {};
    }

    // 嘗試從外部 JSON 解析 metadata，若查無項目或傳入自訂 URL 則走 Fallback 流程
    try {
      if (request.media.contentId) {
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
      castDebugLogger.warn(LOG_TAG, 'Lookup in content.json failed or bypassed, falling back to default stream.');
    }

    // 若未解析出 contentUrl，填入可順利播放的標準 DASH 測試串流
    if (!request.media.contentUrl) {
      request.media.contentUrl = DEFAULT_FALLBACK_MPD;
      request.media.contentType = StreamType.DASH;
    }

    castDebugLogger.warn(LOG_TAG, 'Playable URL: ' + request.media.contentUrl);

    // -------------------------------------------------------------------------
    // [重現 b/589121499 缺陷的核心區塊]
    // -------------------------------------------------------------------------
    const requestedStartTime = request.currentTime || 0;
    castDebugLogger.warn(LOG_TAG, `[REPRO] Requested currentTime: ${requestedStartTime}s`);

    // 1. 宣告內嵌片頭廣告 (position = 0, isEmbedded = true)
    const preRollBreak = new cast.framework.messages.Break(
        'repro_pre_roll_break_1',
        ['repro_ad_clip_1'],
        0 // position 0: 片頭廣告 (Pre-roll)
    );
    preRollBreak.duration = 60; // 廣告長度 60s
    preRollBreak.isEmbedded = true; // 關鍵條件：宣告為 SSAI 內嵌廣告

    // 2.1 當起播時間 > 0，標記為已觀看 (isWatched = true)
    // if (requestedStartTime > 0) {
    //  castDebugLogger.warn(
    //      LOG_TAG,
    //      `[REPRO] requestedStartTime (${requestedStartTime}s) > 0, marking break as isWatched = true`
    //  );
    //  preRollBreak.isWatched = true; // 關鍵條件：觸發 seekToBreakEnd 導致起播進度被洗為 0
    // }

    // 2.2 如果使用者起播時間在廣告之後，直接不把該廣告放進 breaks 陣列
  if (requestedStartTime === 0) {
    request.media.breaks = [preRollBreak];
    request.media.breakClips = [clip];
    } else {
    // requestedStartTime > 0: 不宣告 pre-roll break，保護起播位置
    request.media.breaks = [];
    request.media.breakClips = [];
  }


    // 3. 建立對應的 BreakClip
    const clip = new cast.framework.messages.BreakClip('repro_ad_clip_1');
    clip.duration = 60;

    request.media.breaks = [preRollBreak];
    request.media.breakClips = [clip];
    // -------------------------------------------------------------------------

    return request;
  }
);

// =============================================================================
// 3. 監聽 MEDIA_STATUS 驗證結果
// =============================================================================
let hasLoggedFirstPlaying = false;
playerManager.addEventListener(
  cast.framework.events.EventType.MEDIA_STATUS,
  (event) => {
    const status = event.mediaStatus;
    if (status && status.playerState === 'PLAYING') {
      if (!hasLoggedFirstPlaying) {
        hasLoggedFirstPlaying = true;
        castDebugLogger.error(
            LOG_TAG,
            `[BUG TRIGGERED] First PLAYING streamPosition: ${status.currentTime}s`
        );
      }
    } else if (status && status.playerState === 'IDLE') {
      hasLoggedFirstPlaying = false;
    }
  }
);

// =============================================================================
// 4. Smart Display 觸控 UI 控制 (Browse Content & Controls)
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

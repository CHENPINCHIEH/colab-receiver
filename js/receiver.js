const context = cast.framework.CastReceiverContext.getInstance();
const playerManager = context.getPlayerManager();

// Media Sample API Values
const SAMPLE_URL = "https://storage.googleapis.com/cpe-sample-media/content.json";
const StreamType = {
  DASH: 'application/dash+xml',
  HLS: 'application/x-mpegurl'
};
const TEST_STREAM_TYPE = StreamType.DASH;

// Debug Logger
const castDebugLogger = cast.debug.CastDebugLogger.getInstance();
const LOG_TAG = 'MyAPP.LOG';

// Enable debug logger and show a 'DEBUG MODE' overlay at top left corner.
castDebugLogger.setEnabled(true);

// Set verbosity level for Core events.
castDebugLogger.loggerLevelByEvents = {
  'cast.framework.events.category.CORE': cast.framework.LoggerLevel.INFO,
  'cast.framework.events.EventType.MEDIA_STATUS': cast.framework.LoggerLevel.DEBUG
};

// Set verbosity level for custom tags.
castDebugLogger.loggerLevelByTags = {
  LOG_TAG: cast.framework.LoggerLevel.DEBUG,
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

playerManager.setMessageInterceptor(
  cast.framework.messages.MessageType.LOAD,
  async request => {
    castDebugLogger.info(LOG_TAG, 'Intercepting LOAD request');
    castDebugLogger.info(LOG_TAG, "== [Cast SDK Version] ==" + cast.framework.VERSION);

    // Map contentId to entity
    if (request.media && request.media.entity) {
      request.media.contentId = request.media.entity;
    }

    try {
      // Fetch repository metadata
      const data = await makeRequest('GET', SAMPLE_URL);
      
      // Obtain resources by contentId from downloaded repository metadata.
      let item = data[request.media.contentId];
      if (!item) {
        castDebugLogger.error(LOG_TAG, 'Content not found');
        throw undefined;
      }

      // Adjusting request to make requested content playable
      request.media.contentType = TEST_STREAM_TYPE;

      // Configure player to parse DASH content
      if (TEST_STREAM_TYPE == StreamType.DASH) {
        request.media.contentUrl = item.stream.dash;
      } else if (TEST_STREAM_TYPE == StreamType.HLS) {
        request.media.contentUrl = item.stream.hls;
        request.media.hlsSegmentFormat = cast.framework.messages.HlsSegmentFormat.FMP4;
        request.media.hlsVideoSegmentFormat = cast.framework.messages.HlsVideoSegmentFormat.FMP4;
      }

      castDebugLogger.warn(LOG_TAG, 'Playable URL:', request.media.contentUrl);

      // Add metadata
      let metadata = new cast.framework.messages.GenericMediaMetadata();
      metadata.title = item.title;
      metadata.subtitle = item.author;
      request.media.metadata = metadata;

      // =========================================================================
      // [重現 b/589121499 的關鍵程式碼區塊]
      // =========================================================================
      const requestedStartTime = request.currentTime || 0;
      castDebugLogger.info(LOG_TAG, `[REPRO] Requested currentTime: ${requestedStartTime}`);

      // 1. 建立內嵌片頭廣告 (Embedded Pre-roll Break)
      const preRollBreak = new cast.framework.messages.Break(
          'repro_pre_roll_break_1',
          ['repro_ad_clip_1'],
          0 // position 0 代表片頭廣告
      );
      preRollBreak.duration = 60; // 廣告長度 60 秒
      preRollBreak.isEmbedded = true; // 關鍵條件：宣告為 SSAI 內嵌廣告

      // 2. 模擬 OP 邏輯：起播時間在廣告之後時標記為已觀看 (isWatched = true)
      if (requestedStartTime > 0) {
        castDebugLogger.warn(
            LOG_TAG,
            `[REPRO] requestedStartTime (${requestedStartTime}s) > 0, marking break as isWatched = true`
        );
        preRollBreak.isWatched = true;
      }

      // 3. 建立對應的 BreakClip
      const clip = new cast.framework.messages.BreakClip('repro_ad_clip_1');
      clip.duration = 60;

      // 4. 掛載進媒體物件
      request.media.breaks = [preRollBreak];
      request.media.breakClips = [clip];
      // =========================================================================

      return request;
    } catch (error) {
      castDebugLogger.error(LOG_TAG, 'Error in message interceptor:', error);
      throw error;
    }
  });

// 監聽 MediaStatus 以驗證重現結果
let hasLoggedFirstPlaying = false;
playerManager.addEventListener(
  cast.framework.events.EventType.MEDIA_STATUS,
  event => {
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

// Optimizing for smart displays
const touchControls = cast.framework.ui.Controls.getInstance();
const playerData = new cast.framework.ui.PlayerData();
const playerDataBinder = new cast.framework.ui.PlayerDataBinder(playerData);

let browseItems = getBrowseItems();

function getBrowseItems() {
  let browseItems = [];
  (async () => {
    try {
      const data = await makeRequest('GET', SAMPLE_URL);
      Object.entries(data).forEach(([key, value]) => {
        let item = new cast.framework.ui.BrowseItem();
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
  return browseItems;
}

let browseContent = new cast.framework.ui.BrowseContent();
browseContent.title = 'Up Next';
browseContent.items = browseItems;
browseContent.targetAspectRatio =
  cast.framework.ui.BrowseImageAspectRatio.LANDSCAPE_16_TO_9;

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
  });

context.start();

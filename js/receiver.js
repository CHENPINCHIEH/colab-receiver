playerManager.setMessageInterceptor(
  cast.framework.messages.MessageType.LOAD,
  async (request) => {
    castDebugLogger.info(LOG_TAG, 'Intercepting LOAD request');
    castDebugLogger.info(LOG_TAG, "== [Cast SDK Version] ==" + cast.framework.VERSION);

    // 1. 如果 Sender 沒有指定 contentUrl，給予預設的 DASH 測試影片 (Angel One)
    if (!request.media.contentUrl) {
      request.media.contentUrl = 'https://storage.googleapis.com/shaka-demo-assets/angel-one/dash.mpd';
      request.media.contentType = 'application/dash+xml';
    }

    castDebugLogger.warn(LOG_TAG, 'Playable URL: ' + request.media.contentUrl);

    // =========================================================================
    // [重現 b/589121499 缺陷核心邏輯]
    // =========================================================================
    const requestedStartTime = request.currentTime || 0;
    castDebugLogger.warn(LOG_TAG, `[REPRO] Requested currentTime: ${requestedStartTime}s`);

    // 建立片頭內嵌廣告 (Embedded Pre-roll Break)
    const preRollBreak = new cast.framework.messages.Break(
        'repro_pre_roll_break_1',
        ['repro_ad_clip_1'],
        0 // position 0 代表片頭廣告
    );
    preRollBreak.duration = 60; // 廣告長度 60 秒
    preRollBreak.isEmbedded = true; // 關鍵條件：標記為 SSAI 內嵌廣告

    // 當起播時間 > 0 時，標記為已看過 (isWatched = true)
    if (requestedStartTime > 0) {
      castDebugLogger.warn(
          LOG_TAG,
          `[REPRO] requestedStartTime (${requestedStartTime}s) > 0, marking break as isWatched = true`
      );
      preRollBreak.isWatched = true;
    }

    const clip = new cast.framework.messages.BreakClip('repro_ad_clip_1');
    clip.duration = 60;

    request.media.breaks = [preRollBreak];
    request.media.breakClips = [clip];
    // =========================================================================

    return request;
  }
);

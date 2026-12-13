import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';
import { createAppServer } from '../../server.ts';
import { GAME_SESSION_STATES } from '../sessions/stateMachine.ts';
import { evaluateBestLudoMove, type BoardAnalysisResult } from '../strategy/ludoEngine.ts';

function buildMinimalJpeg(width: number, height: number, fillByte: number): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
  ]);
  const sof0 = Buffer.alloc(13);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(11, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1;
  sof0[10] = 1;
  sof0[11] = 0x11;
  sof0[12] = 0;
  const sosAndData = Buffer.from([
    0xff,
    0xda,
    0x00,
    0x08,
    0x01,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00,
    fillByte,
    0x00,
  ]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, sof0, sosAndData, eoi]);
}

describe('LUDO AI LIVE — Frame-Verified Streaming, Mobile Commands & Strategy Engine', () => {
  let baseUrl = '';
  let wsUrl = '';
  let closeServer: () => Promise<void>;

  before(async () => {
    const srv = await createAppServer({ dbPath: ':memory:', attachVite: false });
    await new Promise<void>((resolve) => {
      srv.httpServer.listen(0, '127.0.0.1', () => {
        const addr = srv.httpServer.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
          wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
        }
        resolve();
      });
    });

    closeServer = () =>
      new Promise<void>((resolve) => {
        srv.connectionManager.close();
        srv.httpServer.close(() => resolve());
      });
  });

  after(async () => {
    await closeServer();
  });

  it('reports real health check status with rulesEngine and multi-platform capabilities', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      ok: boolean;
      phase: number;
      capabilities: {
        auth: boolean;
        websocket: boolean;
        sqlite: boolean;
        multiPlatformStreaming: boolean;
        platforms: string[];
        rulesEngine: boolean;
      };
    };
    assert.equal(body.ok, true);
    assert.equal(body.phase, 3);
    assert.equal(body.capabilities.auth, true);
    assert.equal(body.capabilities.websocket, true);
    assert.equal(body.capabilities.sqlite, true);
    assert.equal(body.capabilities.multiPlatformStreaming, true);
    assert.deepEqual(body.capabilities.platforms, ['android', 'ios']);
    assert.equal(body.capabilities.rulesEngine, true);
  });

  it('rejects unauthenticated requests to protected endpoints', async () => {
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 401);
    const frameRes = await fetch(`${baseUrl}/api/sessions/latest-frame`);
    assert.equal(frameRes.status, 401);
    const apkStatusRes = await fetch(`${baseUrl}/api/downloads/android-status`);
    assert.equal(apkStatusRes.status, 401);
  });

  it('honestly reports Android APK availability as false when no APK has been built yet', async () => {
    const apkRes = await fetch(`${baseUrl}/api/downloads/android-apk`);
    assert.equal(apkRes.status, 404);
  });

  it('keeps screenSharingActive strictly false until a real JPEG frame arrives and relays start commands', async () => {
    const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'player1@ludoai.test',
        displayName: 'Player One',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(registerRes.status, 201);
    const registerBody = (await registerRes.json()) as { token: string };

    const statusRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${registerBody.token}` },
    });
    const initialStatus = (await statusRes.json()) as {
      mobileConnected: boolean;
      screenSharingActive: boolean;
      sessionState: string;
      allStates: string[];
    };
    assert.equal(initialStatus.mobileConnected, false);
    assert.equal(initialStatus.screenSharingActive, false);
    assert.equal(initialStatus.sessionState, 'DISCONNECTED');
    assert.equal(initialStatus.allStates.length, 17);
    assert.deepEqual(initialStatus.allStates, [...GAME_SESSION_STATES]);

    const pairRes = await fetch(`${baseUrl}/api/devices/mobile-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${registerBody.token}`,
      },
      body: JSON.stringify({ platform: 'android' }),
    });
    const pairBody = (await pairRes.json()) as { token: string };

    const androidMessages: Array<{ type: string; [key: string]: unknown }> = [];
    const androidWs = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${pairBody.token}`,
        'x-device-platform': 'android',
        'x-device-name': 'Pixel 8 Pro',
        'x-android-version': '15',
      },
    });

    await new Promise<void>((resolve, reject) => {
      androidWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string };
        androidMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      androidWs.on('error', reject);
    });

    // Dashboard can dispatch start_screen_share command to connected mobile device
    const cmdRes = await fetch(`${baseUrl}/api/stream/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${registerBody.token}`,
      },
      body: JSON.stringify({ command: 'start_screen_share' }),
    });
    assert.equal(cmdRes.status, 200);
    const cmdBody = (await cmdRes.json()) as { dispatched: boolean; platform: string };
    assert.equal(cmdBody.dispatched, true);
    assert.equal(cmdBody.platform, 'android');

    await new Promise((r) => setTimeout(r, 50));
    assert.ok(androidMessages.some((m) => m.type === 'command:start_screen_share'));

    // screen:sharing_started BEFORE frames arrive must NOT falsely mark screenSharingActive true
    androidWs.send(JSON.stringify({ type: 'screen:sharing_started' }));
    await new Promise((r) => setTimeout(r, 60));

    const beforeFramesRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${registerBody.token}` },
    });
    const beforeFrames = (await beforeFramesRes.json()) as {
      screenSharingActive: boolean;
      capturePending: boolean;
      sessionState: string;
    };
    assert.equal(beforeFrames.screenSharingActive, false);
    assert.equal(beforeFrames.capturePending, true);
    assert.equal(beforeFrames.sessionState, 'WAITING_FOR_SCREEN_SHARE');

    // Now send a real valid JPEG frame -> screenSharingActive becomes true & enters SEARCHING_FOR_LUDO
    const jpeg1 = buildMinimalJpeg(1080, 1920, 0x33);
    androidWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 1,
        capturedAt: Date.now(),
        dataBase64: jpeg1.toString('base64'),
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    const afterFrameRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${registerBody.token}` },
    });
    const afterFrame = (await afterFrameRes.json()) as {
      screenSharingActive: boolean;
      capturePending: boolean;
      sessionState: string;
    };
    assert.equal(afterFrame.screenSharingActive, true);
    assert.equal(afterFrame.capturePending, false);
    assert.equal(afterFrame.sessionState, 'SEARCHING_FOR_LUDO');

    androidWs.close();
    await new Promise((r) => setTimeout(r, 80));
  });

  it('supports iOS ReplayKit streaming, duplicate skipping, malformed rejection, and cross-user isolation', async () => {
    const login1Res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'player1@ludoai.test',
        password: 'StrongPassword123!',
      }),
    });
    const { token: user1Token } = (await login1Res.json()) as { token: string };

    const reg2Res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'player2@ludoai.test',
        displayName: 'Player Two',
        password: 'StrongPassword123!',
      }),
    });
    const { token: user2Token } = (await reg2Res.json()) as { token: string };

    const iosTokenRes = await fetch(`${baseUrl}/api/devices/mobile-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user1Token}`,
      },
      body: JSON.stringify({ platform: 'ios' }),
    });
    const iosPair = (await iosTokenRes.json()) as { token: string };

    const iosWs = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${iosPair.token}`,
        'x-device-platform': 'ios',
        'x-device-name': 'iPhone 15 Pro',
        'x-os-version': '18.2',
      },
    });

    const iosMessages: Array<{ type: string; [key: string]: unknown }> = [];
    await new Promise<void>((resolve, reject) => {
      iosWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string };
        iosMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      iosWs.on('error', reject);
    });

    const jpeg1 = buildMinimalJpeg(1080, 1920, 0x2a);
    iosWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 1,
        capturedAt: Date.now(),
        dataBase64: jpeg1.toString('base64'),
      })
    );
    await new Promise((r) => setTimeout(r, 60));

    // Duplicate frame skipped
    iosWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 2,
        capturedAt: Date.now(),
        dataBase64: jpeg1.toString('base64'),
      })
    );
    await new Promise((r) => setTimeout(r, 60));
    const ack2 = iosMessages.find((m) => m.type === 'frame:ack' && m.seq === 2);
    assert.ok(ack2);
    assert.equal(ack2.duplicateSkipped, true);

    // Malformed frame rejected
    iosWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 3,
        capturedAt: Date.now(),
        dataBase64: Buffer.from('BAD_FRAME').toString('base64'),
      })
    );
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(iosMessages.some((m) => m.type === 'frame:error' && m.seq === 3));

    // Binary frame stored & isolated per user
    const jpeg2 = buildMinimalJpeg(720, 1280, 0x7b);
    iosWs.send(jpeg2, { binary: true });
    await new Promise((r) => setTimeout(r, 60));

    const latestP1 = await fetch(`${baseUrl}/api/sessions/latest-frame`, {
      headers: { Authorization: `Bearer ${user1Token}` },
    });
    assert.equal(latestP1.status, 200);
    assert.deepEqual(Buffer.from(await latestP1.arrayBuffer()), jpeg2);

    const latestP2 = await fetch(`${baseUrl}/api/sessions/latest-frame`, {
      headers: { Authorization: `Bearer ${user2Token}` },
    });
    assert.equal(latestP2.status, 404);

    iosWs.close();
  });

  it('deterministically ranks legal Ludo moves and avoids recommendations on opponent turns or uncertain boards', () => {
    const captureScenario: BoardAnalysisResult = {
      isLudoNairaScreen: true,
      gamePhase: 'ACTIVE_MATCH',
      boardRecognized: true,
      boardConfidence: 0.94,
      userColor: 'red',
      activePlayer: 'red',
      isUserTurn: true,
      diceVisible: true,
      diceValue: 4,
      winner: null,
      sceneSummary: 'Red rolled 4 with capture opportunity',
      uncertaintyReason: null,
      players: [],
      tokens: [
        // R1 at global 10 -> +4 reaches global 14 (non-safe square occupied by Green!)
        {
          id: 'R1',
          color: 'red',
          zone: 'track',
          progress: 10,
          globalTrackIndex: 10,
          onSafeSquare: false,
          xPercent: 28.5,
          yPercent: 46.2,
        },
        // R2 at global 2 -> +4 reaches global 6 (no capture)
        {
          id: 'R2',
          color: 'red',
          zone: 'track',
          progress: 2,
          globalTrackIndex: 2,
          onSafeSquare: false,
          xPercent: 40.0,
          yPercent: 72.0,
        },
        // Green opponent sitting on global 14
        {
          id: 'G1',
          color: 'green',
          zone: 'track',
          progress: 1,
          globalTrackIndex: 14,
          onSafeSquare: false,
          xPercent: 35.0,
          yPercent: 32.0,
        },
      ],
    };

    const evalResult = evaluateBestLudoMove(captureScenario);
    assert.equal(evalResult.hasRecommendation, true);
    assert.equal(evalResult.recommendedMove?.tokenId, 'R1');
    assert.ok(evalResult.recommendedMove?.actionSummary.includes('capture Green'));
    assert.ok(evalResult.recommendedMove?.destinationSummary.includes('captures Green'));
    assert.ok(evalResult.recommendedMove?.voiceInstruction.includes('Move your red token R1 forward four spaces'));
    assert.equal(evalResult.recommendedMove?.highlightPercent.x, 28.5);

    const uncertainScenario: BoardAnalysisResult = {
      ...captureScenario,
      boardConfidence: 0.35,
      uncertaintyReason: 'Dice obscured',
    };
    const uncertainEval = evaluateBestLudoMove(uncertainScenario);
    assert.equal(uncertainEval.hasRecommendation, false);
    assert.equal(uncertainEval.recommendedMove, null);
  });

  it('supports direct browser screen sharing with frame verification, browser platform tracking, and clean stop', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'browserplayer@ludoai.test',
        displayName: 'Browser Player',
        password: 'StrongPassword123!',
        clientType: 'dashboard',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token } = (await regRes.json()) as { token: string };

    const dashboardMessages: Array<{ type: string; payload?: Record<string, unknown>; [key: string]: unknown }> = [];
    const dashboardWs = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      dashboardWs.on('open', () => {
        dashboardWs.send(JSON.stringify({ type: 'auth', token }));
      });
      dashboardWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; payload?: Record<string, unknown> };
        dashboardMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      dashboardWs.on('error', reject);
    });

    // Browser requests start -> capturePending true, screenSharingActive strictly false until frame arrives
    dashboardWs.send(
      JSON.stringify({
        type: 'screen:sharing_started',
        deviceName: 'Browser Entire Screen',
        screenWidth: 1920,
        screenHeight: 1080,
      })
    );
    await new Promise((r) => setTimeout(r, 60));

    const pendingRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const pendingStatus = (await pendingRes.json()) as {
      screenSharingActive: boolean;
      capturePending: boolean;
      capturePlatform: string | null;
      captureDeviceName: string | null;
      sessionState: string;
    };
    assert.equal(pendingStatus.screenSharingActive, false);
    assert.equal(pendingStatus.capturePending, true);
    assert.equal(pendingStatus.capturePlatform, 'browser');
    assert.equal(pendingStatus.captureDeviceName, 'Browser Entire Screen');
    assert.equal(pendingStatus.sessionState, 'WAITING_FOR_SCREEN_SHARE');

    // Browser sends real JPEG frame -> screenSharingActive becomes true & frame:preview returns
    const browserJpeg = buildMinimalJpeg(1280, 720, 0x4f);
    dashboardWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 1,
        capturedAt: Date.now(),
        width: 1280,
        height: 720,
        dataBase64: `data:image/jpeg;base64,${browserJpeg.toString('base64')}`,
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    const activeRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const activeStatus = (await activeRes.json()) as {
      screenSharingActive: boolean;
      capturePending: boolean;
      capturePlatform: string | null;
      sessionState: string;
      activeSession: { platform?: string } | null;
    };
    assert.equal(activeStatus.screenSharingActive, true);
    assert.equal(activeStatus.capturePending, false);
    assert.equal(activeStatus.capturePlatform, 'browser');
    assert.equal(activeStatus.sessionState, 'SEARCHING_FOR_LUDO');
    assert.equal(activeStatus.activeSession?.platform, 'browser');

    assert.ok(dashboardMessages.some((m) => m.type === 'frame:ack' && m.accepted === true));
    assert.ok(
      dashboardMessages.some(
        (m) => m.type === 'frame:preview' && m.payload?.platform === 'browser'
      )
    );

    const frameCheck = await fetch(`${baseUrl}/api/sessions/latest-frame`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(frameCheck.status, 200);
    assert.deepEqual(Buffer.from(await frameCheck.arrayBuffer()), browserJpeg);

    // Browser stops screen sharing -> stream clears and session ends in archive
    dashboardWs.send(JSON.stringify({ type: 'screen:sharing_stopped' }));
    await new Promise((r) => setTimeout(r, 60));

    const stoppedRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const stoppedStatus = (await stoppedRes.json()) as {
      screenSharingActive: boolean;
      capturePending: boolean;
      sessionState: string;
    };
    assert.equal(stoppedStatus.screenSharingActive, false);
    assert.equal(stoppedStatus.capturePending, false);
    assert.equal(stoppedStatus.sessionState, 'DISCONNECTED');

    const sessionsRes = await fetch(`${baseUrl}/api/sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sessionsBody = (await sessionsRes.json()) as {
      sessions: Array<{ platform: string; state: string }>;
    };
    assert.equal(sessionsBody.sessions[0]?.platform, 'browser');
    assert.equal(sessionsBody.sessions[0]?.state, 'SESSION_ENDED');

    const clearedFrameRes = await fetch(`${baseUrl}/api/sessions/latest-frame`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(clearedFrameRes.status, 404);

    dashboardWs.close();
  });

  it('authenticates integrated Android WebView + native MediaProjection service with the same user token', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'nativeandroid@ludoai.test',
        displayName: 'Native Android Player',
        password: 'StrongPassword123!',
        clientType: 'dashboard',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token } = (await regRes.json()) as { token: string };

    // 1. WebView connects as dashboard using the user token
    const webviewMessages: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const webviewWs = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      webviewWs.on('open', () => {
        webviewWs.send(JSON.stringify({ type: 'auth', token }));
      });
      webviewWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; payload?: Record<string, unknown> };
        webviewMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      webviewWs.on('error', reject);
    });

    // 2. Native Android ForegroundService connects using the SAME token with x-device-platform: android
    const nativeMessages: Array<{ type: string; [key: string]: unknown }> = [];
    const nativeWs = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        'x-device-platform': 'android',
        'x-device-name': 'Google Pixel 8',
        'x-android-version': '15',
      },
    });
    await new Promise<void>((resolve, reject) => {
      nativeWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string };
        nativeMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      nativeWs.on('error', reject);
    });

    // 3. Projection starts -> still false until first real JPEG arrives -> then true + preview sent to WebView
    nativeWs.send(JSON.stringify({ type: 'screen:sharing_started', screenWidth: 720, screenHeight: 1600 }));
    await new Promise((r) => setTimeout(r, 50));

    const pendingRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const pending = (await pendingRes.json()) as {
      mobileConnected: boolean;
      screenSharingActive: boolean;
      capturePending: boolean;
    };
    assert.equal(pending.mobileConnected, true);
    assert.equal(pending.screenSharingActive, false);
    assert.equal(pending.capturePending, true);

    const frameJpeg = buildMinimalJpeg(720, 1600, 0x5c);
    nativeWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 1,
        capturedAt: Date.now(),
        width: 720,
        height: 1600,
        dataBase64: frameJpeg.toString('base64'),
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    const activeRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const active = (await activeRes.json()) as {
      screenSharingActive: boolean;
      capturePlatform: string | null;
      dashboardClients: number;
    };
    assert.equal(active.screenSharingActive, true);
    assert.equal(active.capturePlatform, 'android');
    assert.equal(active.dashboardClients, 1);
    assert.ok(webviewMessages.some((m) => m.type === 'frame:preview'));

    // 4. Dashboard STOP SCREEN SHARING relays command:stop_screen_share to native service, and stop clears frame
    const stopCmdRes = await fetch(`${baseUrl}/api/stream/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ command: 'stop_screen_share' }),
    });
    assert.equal(stopCmdRes.status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(nativeMessages.some((m) => m.type === 'command:stop_screen_share'));

    nativeWs.send(JSON.stringify({ type: 'screen:sharing_stopped' }));
    await new Promise((r) => setTimeout(r, 60));

    const stoppedRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const stopped = (await stoppedRes.json()) as { screenSharingActive: boolean };
    assert.equal(stopped.screenSharingActive, false);

    nativeWs.close();
    webviewWs.close();
  });

  it('sets Permissions-Policy display-capture=*, camera=* header and completes iOS ReplayKit auth + frame + stop lifecycle', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const policyHeader = healthRes.headers.get('permissions-policy') ?? '';
    assert.ok(policyHeader.includes('display-capture=*'));
    assert.ok(policyHeader.includes('camera=*'));

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'iosreplay@ludoai.test',
        displayName: 'iPhone Player',
        password: 'StrongPassword123!',
        clientType: 'dashboard',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token } = (await regRes.json()) as { token: string };

    // Simulates SampleHandler.swift opening WS and sending explicit JSON auth + screen:sharing_started after auth:ok
    const iosExtWs = new WebSocket(wsUrl);
    const extMessages: Array<{ type: string; [key: string]: unknown }> = [];

    await new Promise<void>((resolve, reject) => {
      iosExtWs.on('open', () => {
        iosExtWs.send(
          JSON.stringify({
            type: 'auth',
            token,
            clientType: 'ios',
            deviceName: 'iPhone 16 Pro',
            deviceModel: 'iPhone17,1',
            osVersion: '18.3',
          })
        );
      });
      iosExtWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string };
        extMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      iosExtWs.on('error', reject);
    });

    iosExtWs.send(
      JSON.stringify({
        type: 'screen:sharing_started',
        screenWidth: 1179,
        screenHeight: 2556,
      })
    );
    await new Promise((r) => setTimeout(r, 50));

    const pendingRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const pending = (await pendingRes.json()) as {
      mobileConnected: boolean;
      capturePlatform: string | null;
      screenSharingActive: boolean;
      capturePending: boolean;
      aiAnalyzing: boolean;
    };
    assert.equal(pending.mobileConnected, true);
    assert.equal(pending.capturePlatform, 'ios');
    assert.equal(pending.screenSharingActive, false);
    assert.equal(pending.capturePending, true);
    assert.equal(typeof pending.aiAnalyzing, 'boolean');

    const iosJpeg = buildMinimalJpeg(540, 960, 0x6d);
    iosExtWs.send(
      JSON.stringify({
        type: 'screen:frame',
        seq: 1,
        capturedAt: Date.now(),
        width: 540,
        height: 960,
        dataBase64: iosJpeg.toString('base64'),
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    const activeRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const active = (await activeRes.json()) as {
      screenSharingActive: boolean;
      capturePlatform: string | null;
    };
    assert.equal(active.screenSharingActive, true);
    assert.equal(active.capturePlatform, 'ios');
    assert.ok(extMessages.some((m) => m.type === 'frame:ack' && m.accepted === true));

    iosExtWs.send(JSON.stringify({ type: 'screen:sharing_stopped' }));
    await new Promise((r) => setTimeout(r, 50));

    const stoppedRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const stopped = (await stoppedRes.json()) as {
      screenSharingActive: boolean;
      capturePending: boolean;
    };
    assert.equal(stopped.screenSharingActive, false);
    assert.equal(stopped.capturePending, false);

    iosExtWs.close();
  });

  it('supports live browser camera mode transmission, CV visibility gating, and clean camera stop', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'cameraplayer@ludoai.test',
        displayName: 'Camera Player',
        password: 'StrongPassword123!',
        clientType: 'dashboard',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token } = (await regRes.json()) as { token: string };

    const cameraMessages: Array<{ type: string; payload?: Record<string, unknown>; [key: string]: unknown }> = [];
    const cameraWs = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      cameraWs.on('open', () => {
        cameraWs.send(JSON.stringify({ type: 'auth', token }));
      });
      cameraWs.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; payload?: Record<string, unknown> };
        cameraMessages.push(msg);
        if (msg.type === 'auth:ok') resolve();
      });
      cameraWs.on('error', reject);
    });

    cameraWs.send(
      JSON.stringify({
        type: 'screen:sharing_started',
        captureMode: 'camera',
        source: 'camera',
        deviceName: 'Rear Camera (environment)',
        screenWidth: 1280,
        screenHeight: 720,
      })
    );
    await new Promise((r) => setTimeout(r, 60));

    const pendingRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const pendingStatus = (await pendingRes.json()) as {
      capturePlatform: string | null;
      capturePending: boolean;
      screenSharingActive: boolean;
    };
    assert.equal(pendingStatus.capturePlatform, 'camera');
    assert.equal(pendingStatus.capturePending, true);
    assert.equal(pendingStatus.screenSharingActive, false);

    // Send a valid camera JPEG frame with cvBoardVisible: false (skips Gemini call, still verifies live camera stream)
    const camJpeg1 = buildMinimalJpeg(960, 540, 0x3a);
    cameraWs.send(
      JSON.stringify({
        type: 'screen:frame',
        captureMode: 'camera',
        source: 'camera',
        cvBoardVisible: false,
        seq: 1,
        capturedAt: Date.now(),
        width: 960,
        height: 540,
        dataBase64: `data:image/jpeg;base64,${camJpeg1.toString('base64')}`,
      })
    );
    await new Promise((r) => setTimeout(r, 70));

    const activeRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const activeStatus = (await activeRes.json()) as {
      capturePlatform: string | null;
      screenSharingActive: boolean;
      aiAnalyzing: boolean;
      activeSession: { platform?: string } | null;
    };
    assert.equal(activeStatus.capturePlatform, 'camera');
    assert.equal(activeStatus.screenSharingActive, true);
    assert.equal(activeStatus.aiAnalyzing, false);
    assert.equal(activeStatus.activeSession?.platform, 'camera');
    assert.ok(cameraMessages.some((m) => m.type === 'frame:ack' && m.accepted === true));

    // Stop camera -> clears buffered frames and ends camera session
    cameraWs.send(JSON.stringify({ type: 'screen:sharing_stopped' }));
    await new Promise((r) => setTimeout(r, 60));

    const stoppedRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const stoppedStatus = (await stoppedRes.json()) as {
      screenSharingActive: boolean;
      sessionState: string;
    };
    assert.equal(stoppedStatus.screenSharingActive, false);
    assert.equal(stoppedStatus.sessionState, 'DISCONNECTED');

    cameraWs.close();
  });
});




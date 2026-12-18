import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { openIllustratorIfClosed } from './local_checks.mjs';

const owner = 'illustrator-native-workflow';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const runtime = fileURLToPath(new URL('../helper/service.py',import.meta.url));
const python = process.argv.slice(2).find(a=>a.startsWith('--bridge-python='))?.slice('--bridge-python='.length);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function readSettings(configPath) {
  const value = JSON.parse((await fs.readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Number.isInteger(value.port) || value.port < 1024 || value.port > 65535 ||
      typeof value.token !== 'string' || value.token.length < 32) throw new Error('Invalid local bridge configuration');
  return { port: value.port, token: value.token };
}

export function createConnection(configPath, dependencies = {}) {
  const fetchLocal = dependencies.fetch ?? fetch;
  const prepareApplication = dependencies.openApplication ?? openIllustratorIfClosed;
  const settings = dependencies.settings ?? (() => readSettings(configPath));
  const launch = dependencies.launch ?? (async () => {
    if (!python || !path.isAbsolute(python))
      throw new Error('Start an existing bridge or supply --bridge-python= with an absolute path to Python with illustrator_mcp installed.');
    await fs.access(python); await fs.access(runtime);
    await new Promise((resolve, reject) => {
      const child = spawn(python, ['-X', 'utf8', runtime, '--config', configPath], {
        cwd: path.dirname(runtime), shell: false, detached: true, windowsHide: true, stdio: 'ignore'
      });
      child.once('error', () => reject(new Error('Could not start the installed connection helper')));
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  });
  async function request(config, route, body) {
    return fetchLocal(`http://127.0.0.1:${config.port}${route}`, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Illustrator-MCP-Token': config.token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(4000)
    });
  }
  async function inspect(config) {
    let response;
    try { response = await request(config, '/health'); }
    catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return { running: false };
      throw new Error('Connection status uncertain; no extra service was started');
    }
    if (!response.ok) throw new Error('The port is occupied by an unrecognized service');
    const health = await response.json();
    if (health.service !== 'illustrator-mcp-bridge' || health.ok !== true)
      throw new Error('The port is occupied by an unrecognized service');
    // Authenticate against the existing command route before treating a service as usable.
    const auth = await request(config, '/command', { tool: 'health_check', arguments: {} });
    if (auth.status === 409) return { running: true, busy: true, cepConnected: health.cepConnected, managed: false };
    if (!auth.ok) throw new Error('Existing bridge authentication or command endpoint failed');
    const authResult = await auth.json();
    if (authResult.serverOk !== true) throw new Error('Existing bridge did not confirm its identity');
    const managed = await request(config, '/control/status');
    if (managed.status === 401 || managed.status === 404)
      return { running: true, managed: false, cepConnected: authResult.cepConnected };
    if (!managed.ok) throw new Error('Managed bridge status could not be checked');
    const state = await managed.json();
    if (state.managedBy !== owner || typeof state.instance !== 'string')
      throw new Error('Managed bridge identity mismatch');
    return { running: true, managed: true, ...state };
  }
  function busy(state) {
    return Boolean(state.busy || state.activeCommands || state.pendingCommands || state.stopping);
  }
  async function preparePanel(config, state, reused, openIllustrator) {
    let application;
    if (openIllustrator && !state.cepConnected && !busy(state)) {
      application = await prepareApplication();
    }
    const waitingForApplication = application?.action === 'launched' || application?.action === 'already_running';
    const interval = dependencies.pollDelay ?? (waitingForApplication ? 800 : 250);
    const attempts = waitingForApplication ? 35 : 12;
    let checkFailed = false;
    for (let i = 0; i < attempts && !state.cepConnected && !busy(state) && application?.action !== 'unconfirmed'; i++) {
      await pause(interval);
      try {
        state = await inspect(config);
        if (!state.running) throw new Error('Connection exited');
      } catch {
        checkFailed = true;
        break;
      }
    }
    let layer = 'illustrator_panel';
    let nextStep = openIllustrator
      ? '软件尚未连通。先做只读 health_check 和弹窗检查，保留恢复现场，勿重复启动。'
      : '已准备本机服务。若正在执行允许打开软件的 Illustrator 做图任务，可传 openIllustrator=true。';
    if (checkFailed || application?.action === 'unconfirmed') {
      layer = checkFailed ? 'bridge_service' : 'illustrator_launch';
      nextStep = '先用 health_check 和只读检查核实程序、桌面或连接状态，再决定下一步。勿重复启动。';
    } else if (busy(state)) {
      layer = 'bridge_busy';
      nextStep = '现有连接正在处理请求或结束，请稍后做只读检查。';
    } else if (state.cepConnected) {
      layer = 'illustrator_panel_connected';
      nextStep = '运行 health_check，收到 Illustrator 本体的版本回执后再开始做图。';
    }
    return {ok: !checkFailed && (!openIllustrator || layer === 'illustrator_panel_connected'), layer,
      serviceRunning: checkFailed ? null : !!state.running, reused, managed: state.managed,
      ...(state.instance ? {instance:state.instance, pid:state.pid} : {}),
      ...(application ? {application} : {}), cepConnected: !!state.cepConnected && !checkFailed,
      readyForDrawing: false, nextStep};
  }
  return {
    async start({openIllustrator = false} = {}) {
      const config = await settings();
      const previous = await inspect(config);
      if (previous.running) return preparePanel(config, previous, true, openIllustrator);
      await launch();
      for (let attempt = 0; attempt < 40; attempt++) {
        await pause(dependencies.pollDelay ?? 250);
        const current = await inspect(config);
        if (current.running) return preparePanel(config, current, false, openIllustrator);
      }
      throw new Error('Connection helper did not become ready; do not launch repeatedly');
    },
    async stop() {
      const config = await settings();
      const current = await inspect(config);
      if (!current.running) return { ok: true, stopped: true, alreadyStopped: true };
      if (current.busy) throw new Error('Drawing is in progress; connection kept running');
      if (!current.managed) throw new Error('This is the original manual service; it was not stopped');
      if (current.activeCommands || current.pendingCommands || current.stopping)
        throw new Error('Connection is busy or already stopping; no process was killed');
      const response = await request(config, '/control/stop', { instance: current.instance });
      if (!response.ok) throw new Error('Stop refused because the connection changed or drawing is in progress');
      for (let attempt = 0; attempt < 30; attempt++) {
        await pause(dependencies.pollDelay ?? 200);
        let state;
        try { state = await inspect(config); }
        catch { continue; } // Socket reset is normal during shutdown; never resend the stop or kill a process.
        if (!state.running) return { ok: true, stopped: true, documentsClosed: false };
        if (state.instance && state.instance !== current.instance)
          return { ok: true, stopped: true, anotherSessionStarted: true, documentsClosed: false };
      }
      throw new Error('Stop was requested but exit is not yet confirmed; no process was killed');
    }
  };
}

/**
 * 腾讯云 EdgeOne Makers (Pages) / Cloudflare Pages 原生边缘函数
 * 自动挂载路由：POST /api/submit（GET /api/submit 用于状态自检）
 *
 * 三种 0 元/官方接入模式（自动识别，按优先级命中）：
 *
 * 【模式 1（推荐 · 0 元免升级飞书套餐）：多维表格个人授权码 PersonalBaseToken】
 *   - FEISHU_PERSONAL_TOKEN（必填）：多维表格右上角「插件 → 自定义插件 → 获取授权码」得到的 pt-xxx
 *   - FEISHU_APP_TOKEN（必填）：表格链接 /base/ 后面的那串 ID（如 H0fDbPCG4a1ZgqsESE8cUnmR6wg）
 *   - FEISHU_TABLE_ID（选填）：留空则自动读取该多维表格的第 1 张数据表，且自动补齐缺失的 18+1 列！
 *
 * 【模式 2（免费企业自建应用）】：
 *   - FEISHU_APP_ID + FEISHU_APP_SECRET + FEISHU_APP_TOKEN（+ 选填 FEISHU_TABLE_ID）
 *
 * 【模式 3（飞书付费版 Webhook 触发器）】：
 *   - FEISHU_WEBHOOK_URL
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Submit-Passcode',
  'Cache-Control': 'no-store'
};

const STANDARD_FIELDS = [
  '门店名/代号',
  '城市',
  '房量/规模',
  '销售姓名',
  '拜访日期',
  '受访角色',
  '商机意向',
  'PMS形态',
  '通信工具',
  '账号是否互踢',
  '旺季催房频次',
  '排班方式',
  '恶意OTA频次',
  '最愿先试模块',
  '单买意愿',
  '信息错配TOP痛点',
  '待补/下次回访重点',
  '访谈总评与分题明细',
  '提交时间'
];

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function formatBeijingTime(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return bj.toISOString().replace('T', ' ').slice(0, 19);
}

async function fetchJson(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch (_) {}
    return { ok: resp.ok, status: resp.status, text, data };
  } finally {
    clearTimeout(timer);
  }
}

function detectMode(env) {
  if ((env.FEISHU_PERSONAL_TOKEN || '').trim() && (env.FEISHU_APP_TOKEN || '').trim()) return 'personal_base_token';
  if ((env.FEISHU_APP_ID || '').trim() && (env.FEISHU_APP_SECRET || '').trim() && (env.FEISHU_APP_TOKEN || '').trim()) return 'app_secret';
  if ((env.FEISHU_WEBHOOK_URL || '').trim()) return 'webhook';
  return 'none';
}

async function getTenantAccessToken(appId, appSecret) {
  const r = await fetchJson('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret })
  });
  if (!r.ok || !r.data || r.data.code !== 0 || !r.data.tenant_access_token) {
    throw new Error('获取飞书应用令牌失败：' + (r.data?.msg || r.text.slice(0, 160)));
  }
  return r.data.tenant_access_token;
}

async function resolveTableId(apiBase, appToken, authHeader, configuredTableId) {
  if (configuredTableId) return configuredTableId;
  const r = await fetchJson(`${apiBase}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables?page_size=20`, {
    method: 'GET',
    headers: { Authorization: authHeader }
  });
  if (!r.ok || !r.data || r.data.code !== 0) {
    throw new Error('读取飞书数据表列表失败：' + (r.data?.msg || r.text.slice(0, 160)));
  }
  const first = r.data?.data?.items?.[0]?.table_id;
  if (!first) throw new Error('该多维表格下未找到数据表');
  return first;
}

async function ensureFieldsExist(apiBase, appToken, tableId, authHeader, fieldsObj) {
  const r = await fetchJson(`${apiBase}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields?page_size=100`, {
    method: 'GET',
    headers: { Authorization: authHeader }
  });
  if (!r.ok || !r.data || r.data.code !== 0) {
    // 读取字段失败时不阻断写入，直接交由写入接口校验
    return;
  }
  const existing = new Set((r.data?.data?.items || []).map(x => x.field_name));
  const missing = Object.keys(fieldsObj).filter(name => !existing.has(name));
  for (const fieldName of missing) {
    await fetchJson(`${apiBase}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify({ field_name: fieldName, type: 1 })
    });
  }
}

async function writeToBitable(apiBase, appToken, configuredTableId, token, cleanPayload) {
  const authHeader = `Bearer ${token}`;
  const tableId = await resolveTableId(apiBase, appToken, authHeader, configuredTableId);
  await ensureFieldsExist(apiBase, appToken, tableId, authHeader, cleanPayload);
  const r = await fetchJson(`${apiBase}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records`, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({ fields: cleanPayload })
  });
  if (!r.ok || !r.data || r.data.code !== 0) {
    throw new Error('写入飞书记录失败：' + (r.data?.msg || r.text.slice(0, 200)));
  }
  return {
    tableId,
    recordId: r.data?.data?.record?.record_id || ''
  };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
}

export async function onRequestGet(context) {
  const env = context?.env || {};
  const mode = detectMode(env);
  return jsonRes({
    ok: true,
    service: 'vex-hotel-sales-survey',
    mode,
    webhookConfigured: mode !== 'none'
  });
}

export async function onRequestPost(context) {
  try {
    const env = context?.env || {};
    const mode = detectMode(env);
    if (mode === 'none') {
      return jsonRes({
        ok: false,
        code: 'WEBHOOK_NOT_CONFIGURED',
        message: '尚未在托管平台环境变量中配置飞书连接参数'
      }, 503);
    }

    const expectedPass = (env.SUBMIT_PASSCODE || '').trim();
    if (expectedPass) {
      const provided = (context.request.headers.get('X-Submit-Passcode') || '').trim();
      if (provided !== expectedPass) {
        return jsonRes({ ok: false, code: 'INVALID_PASSCODE', message: '提交校验码不正确' }, 403);
      }
    }

    let payload;
    try {
      payload = await context.request.json();
    } catch (_) {
      return jsonRes({ ok: false, code: 'INVALID_JSON', message: '请求体不是有效 JSON' }, 400);
    }

    if (!payload || typeof payload !== 'object' || !String(payload['门店名/代号'] || '').trim()) {
      return jsonRes({ ok: false, code: 'MISSING_STORE', message: '缺少必填字段：门店名/代号' }, 400);
    }

    const cleanPayload = {};
    for (const key of STANDARD_FIELDS) {
      cleanPayload[key] = key === '提交时间' ? formatBeijingTime() : String(payload[key] ?? '');
    }

    if (mode === 'personal_base_token') {
      const res = await writeToBitable(
        'https://base-open.feishu.cn',
        env.FEISHU_APP_TOKEN.trim(),
        (env.FEISHU_TABLE_ID || '').trim(),
        env.FEISHU_PERSONAL_TOKEN.trim(),
        cleanPayload
      );
      return jsonRes({
        ok: true,
        code: 0,
        mode,
        message: '已成功写入飞书多维表格',
        recordId: res.recordId,
        submittedAt: cleanPayload['提交时间']
      });
    }

    if (mode === 'app_secret') {
      const tenantToken = await getTenantAccessToken(env.FEISHU_APP_ID.trim(), env.FEISHU_APP_SECRET.trim());
      const res = await writeToBitable(
        'https://open.feishu.cn',
        env.FEISHU_APP_TOKEN.trim(),
        (env.FEISHU_TABLE_ID || '').trim(),
        tenantToken,
        cleanPayload
      );
      return jsonRes({
        ok: true,
        code: 0,
        mode,
        message: '已成功写入飞书多维表格',
        recordId: res.recordId,
        submittedAt: cleanPayload['提交时间']
      });
    }

    // mode === 'webhook'
    const r = await fetchJson(env.FEISHU_WEBHOOK_URL.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(cleanPayload)
    });
    if (!r.ok || (r.data && typeof r.data.code !== 'undefined' && r.data.code !== 0 && r.data.code !== '0')) {
      return jsonRes({
        ok: false,
        code: 'FEISHU_WEBHOOK_ERROR',
        message: r.data?.msg || '飞书接口返回异常',
        detail: r.text.slice(0, 200)
      }, 502);
    }
    return jsonRes({
      ok: true,
      code: 0,
      mode,
      message: '已成功写入飞书多维表格',
      submittedAt: cleanPayload['提交时间']
    });
  } catch (err) {
    return jsonRes({
      ok: false,
      code: 'INTERNAL_ERROR',
      message: err?.name === 'AbortError' ? '连接飞书超时，请重试' : (err?.message || '服务处理异常')
    }, 500);
  }
}

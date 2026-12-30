/**
 * 腾讯云 EdgeOne Makers (Pages) / Cloudflare Pages 原生边缘函数
 * 自动挂载路由：POST /api/submit（GET /api/submit 用于状态自检）
 *
 * 三种接入模式（自动识别）：
 * 【模式 1（推荐 · 0 元免升级）】：FEISHU_PERSONAL_TOKEN + FEISHU_APP_TOKEN（+ 选填 FEISHU_TABLE_ID）
 *   直连飞书多维表格专用域名 https://base-api.feishu.cn
 * 【模式 2（免费企业自建应用）】：FEISHU_APP_ID + FEISHU_APP_SECRET + FEISHU_APP_TOKEN
 * 【模式 3（飞书 Webhook 触发器）】：FEISHU_WEBHOOK_URL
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

async function fetchJson(url, options = {}) {
  const resp = await fetch(url, options);
  const text = await resp.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) {}
  return { ok: resp.ok, status: resp.status, text, data };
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
    throw new Error('获取飞书令牌失败：' + (r.data?.msg || r.text.slice(0, 120)));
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
    throw new Error(`读取数据表失败(${r.status})：` + (r.data?.msg || r.text.slice(0, 120)));
  }
  const first = r.data?.data?.items?.[0]?.table_id;
  if (!first) throw new Error('多维表格下未找到数据表');
  return first;
}

async function filterToExistingFields(apiBase, appToken, tableId, authHeader, cleanPayload) {
  const r = await fetchJson(`${apiBase}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/fields?page_size=100`, {
    method: 'GET',
    headers: { Authorization: authHeader }
  });
  if (!r.ok || !r.data || r.data.code !== 0) {
    return cleanPayload;
  }
  const items = r.data?.data?.items || [];
  if (!items.length) return cleanPayload;
  const existing = new Set(items.map(x => x.field_name));
  const matched = {};
  const extraLines = [];
  for (const [k, v] of Object.entries(cleanPayload)) {
    if (existing.has(k)) {
      matched[k] = v;
    } else if (v) {
      extraLines.push(`${k}：${v}`);
    }
  }
  // 如果表里缺少数列（如提交时间），把非空内容并入明细列防丢；如果一列都没对上，写入表格首列兜底
  if (extraLines.length && existing.has('访谈总评与分题明细')) {
    matched['访谈总评与分题明细'] = [matched['访谈总评与分题明细'] || '', ...extraLines].filter(Boolean).join('\n');
  }
  if (!Object.keys(matched).length) {
    const primaryName = items[0].field_name;
    matched[primaryName] = `${cleanPayload['门店名/代号']}（${cleanPayload['城市'] || '未填城市'}）\n` + extraLines.join('\n');
  }
  return matched;
}

async function writeToBitable(apiBase, appToken, configuredTableId, token, cleanPayload) {
  const authHeader = `Bearer ${token}`;
  const tableId = await resolveTableId(apiBase, appToken, authHeader, configuredTableId);
  const fieldsToWrite = await filterToExistingFields(apiBase, appToken, tableId, authHeader, cleanPayload);
  const r = await fetchJson(`${apiBase}/open-apis/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(tableId)}/records`, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({ fields: fieldsToWrite })
  });
  if (!r.ok || !r.data || r.data.code !== 0) {
    throw new Error(`写入飞书失败(${r.status})：` + (r.data?.msg || r.text.slice(0, 160)));
  }
  return {
    tableId,
    recordId: r.data?.data?.record?.record_id || '',
    writtenColumns: Object.keys(fieldsToWrite).length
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
    apiHost: mode === 'personal_base_token' ? 'base-api.feishu.cn' : (mode === 'app_secret' ? 'open.feishu.cn' : 'webhook'),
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
        'https://base-api.feishu.cn',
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
        writtenColumns: res.writtenColumns,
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
        writtenColumns: res.writtenColumns,
        submittedAt: cleanPayload['提交时间']
      });
    }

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
        detail: r.text.slice(0, 160)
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
      message: String(err?.message || '服务处理异常')
    }, 500);
  }
}

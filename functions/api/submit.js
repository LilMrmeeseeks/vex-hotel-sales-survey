/**
 * 腾讯云 EdgeOne Pages / Cloudflare Pages 原生边缘函数
 * 自动挂载路由：POST /api/submit（GET /api/submit 用于健康检查）
 *
 * 在托管平台控制台 → 项目设置 → 环境变量 中配置：
 * - FEISHU_WEBHOOK_URL（必填）：飞书多维表格自动化生成的 Webhook 地址
 * - SUBMIT_PASSCODE（选填）：如需防外部误提交，可设校验码
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Submit-Passcode',
  'Cache-Control': 'no-store'
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function formatBeijingTime(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return bj.toISOString().replace('T', ' ').slice(0, 19);
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
}

export async function onRequestGet(context) {
  const configured = Boolean(context?.env?.FEISHU_WEBHOOK_URL?.trim());
  return jsonRes({
    ok: true,
    service: 'vex-hotel-sales-survey',
    webhookConfigured: configured
  });
}

export async function onRequestPost(context) {
  try {
    const env = context?.env || {};
    const webhookUrl = (env.FEISHU_WEBHOOK_URL || '').trim();
    if (!webhookUrl) {
      return jsonRes({
        ok: false,
        code: 'WEBHOOK_NOT_CONFIGURED',
        message: '尚未在托管平台环境变量中配置 FEISHU_WEBHOOK_URL'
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

    const cleanPayload = {
      '门店名/代号': String(payload['门店名/代号'] ?? ''),
      '城市': String(payload['城市'] ?? ''),
      '房量/规模': String(payload['房量/规模'] ?? ''),
      '销售姓名': String(payload['销售姓名'] ?? ''),
      '拜访日期': String(payload['拜访日期'] ?? ''),
      '受访角色': String(payload['受访角色'] ?? ''),
      '商机意向': String(payload['商机意向'] ?? ''),
      'PMS形态': String(payload['PMS形态'] ?? ''),
      '通信工具': String(payload['通信工具'] ?? ''),
      '账号是否互踢': String(payload['账号是否互踢'] ?? ''),
      '旺季催房频次': String(payload['旺季催房频次'] ?? ''),
      '排班方式': String(payload['排班方式'] ?? ''),
      '恶意OTA频次': String(payload['恶意OTA频次'] ?? ''),
      '最愿先试模块': String(payload['最愿先试模块'] ?? ''),
      '单买意愿': String(payload['单买意愿'] ?? ''),
      '信息错配TOP痛点': String(payload['信息错配TOP痛点'] ?? ''),
      '待补/下次回访重点': String(payload['待补/下次回访重点'] ?? ''),
      '访谈总评与分题明细': String(payload['访谈总评与分题明细'] ?? ''),
      '提交时间': formatBeijingTime()
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const resp = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(cleanPayload),
        signal: controller.signal
      });
      const text = await resp.text();
      if (!resp.ok) {
        return jsonRes({
          ok: false,
          code: 'FEISHU_HTTP_ERROR',
          status: resp.status,
          message: '飞书接口返回异常状态',
          detail: text.slice(0, 200)
        }, 502);
      }
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (_) {}
      if (parsed && typeof parsed.code !== 'undefined' && parsed.code !== 0 && parsed.code !== '0') {
        return jsonRes({
          ok: false,
          code: 'FEISHU_BIZ_ERROR',
          message: parsed.msg || '飞书接口拒绝写入',
          detail: text.slice(0, 200)
        }, 502);
      }
      return jsonRes({
        ok: true,
        code: 0,
        message: '已成功写入飞书多维表格',
        submittedAt: cleanPayload['提交时间']
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return jsonRes({
      ok: false,
      code: 'INTERNAL_ERROR',
      message: err?.name === 'AbortError' ? '连接飞书超时，请重试' : '服务处理异常'
    }, 500);
  }
}

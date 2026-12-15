export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (err) {
      return text(`gateway error: ${err?.message ?? err}`, 500);
    }
  },
};

async function handle(request, env) {
  const url = new URL(request.url);
  const path = decodePath(url.pathname);

  if (!path) {
    return text('ss-bucket resource gateway');
  }

  const key = path.startsWith('res/') ? path : `res/${path}`;
  const method = request.method.toUpperCase();

  if (method === 'HEAD') {
    const info = await env.R2_BUCKET.head(key);
    if (!info) return notFound(url, key);
    const headers = new Headers();
    headers.set('content-type', info.httpMetadata?.contentType ?? 'application/octet-stream');
    headers.set('content-length', String(info.size));
    headers.set('etag', info.httpEtag);
    headers.set('accept-ranges', 'bytes');
    headers.set('access-control-allow-origin', '*');
    return new Response(null, { status: 200, headers });
  }

  if (method !== 'GET') {
    return new Response('method not allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD', 'Access-Control-Allow-Origin': '*' },
    });
  }

  const options = { onlyIf: request.headers };
  const range = parseRange(request.headers.get('range'));
  if (range) options.range = range;
  let object = null;
  let partial = false;
  try {
    object = await env.R2_BUCKET.get(key, options);
    partial = Boolean(range);
  } catch (err) {
    if (!range) throw err;
    delete options.range;
    object = await env.R2_BUCKET.get(key, options);
    partial = false;
  }
  if (!object) return notFound(url, key);

  if (!object.body) {
    return new Response(null, {
      status: 304,
      headers: { ETag: object.httpEtag, 'Access-Control-Allow-Origin': '*' },
    });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'no-cache');
  headers.set('access-control-allow-origin', '*');
  if (partial) {
    const start = object.range.offset;
    const end = object.range.offset + object.range.length - 1;
    headers.set('content-range', `bytes ${start}-${end}/${object.size}`);
    return new Response(object.body, { status: 206, headers });
  }
  headers.set('accept-ranges', 'bytes');
  return new Response(object.body, { status: 200, headers });
}

function parseRange(header) {
  if (!header) return null;
  const match = /^bytes=(\d+)-(\d*)$/.exec(header.trim());
  if (match) {
    const offset = Number(match[1]);
    if (match[2]) {
      const end = Number(match[2]);
      if (end < offset) return null;
      return { offset, length: end - offset + 1 };
    }
    return { offset, length: undefined };
  }
  const suffix = /^bytes=-(\d+)$/.exec(header.trim());
  if (suffix) return { suffix: Number(suffix[1]) };
  return null;
}

function decodePath(pathname) {
  try {
    return decodeURIComponent(pathname).replace(/^\/+/, '').replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function text(message, status = 200) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'Access-Control-Allow-Origin': '*' },
  });
}

function notFound(url, key) {
  const requestId = crypto.randomUUID().replace(/-/g, '').toUpperCase().substring(0, 24);
  const xmlError = `<Error>
    <Code>NoSuchKey</Code>
    <Message>The specified key does not exist.</Message>
    <RequestId>${requestId}</RequestId>
    <HostId>${url.hostname}</HostId>
    <Key>${key}</Key>
    <RequestUrl>${url.href}</RequestUrl>
  </Error>`;
  
  return new Response(xmlError, {
    status: 404,
    headers: {
      'Content-Type': 'application/xml',
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

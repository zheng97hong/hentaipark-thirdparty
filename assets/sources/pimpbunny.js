(function () {
  const BASE = 'https://pimpbunny.com';
  const MAX_PAGE_BYTES = 8 * 1024 * 1024;

  Park.register({
    apiVersion: 2,
    key: 'pimpbunny',
    name: 'PimpBunny',
    version: '0.1.0',
    minAppVersion: '0.15.6',
    type: 'video',
    category: 'adult',
    color: '#e72e76',
    description: 'Browse PimpBunny videos and play available streams.',
    homepage: BASE,
    domains: ['pimpbunny.com'],
    language: 'en',
    network: { mode: 'auto', origin: BASE, vpnHint: true },
    imageHeaders: { Referer: BASE + '/' },
    media: { mode: 'native', scope: 'session', origin: BASE },
    linkPatterns: ['pimpbunny\\.com/videos/([a-zA-Z0-9_-]{2,200})(?:[/?#]|$)'],
    idPattern: '^[a-zA-Z0-9_-]{2,200}$',
    idExample: 'sample-video-slug',
    defaultFeed: 'latest',
    feeds: [{ key: 'latest', label: 'Latest' }],
    searchHint: 'Search PimpBunny videos',

    validId(value) {
      const id = String(value || '');
      if (!/^[a-zA-Z0-9_-]{2,200}$/.test(id)) throw Park.error('NOT_FOUND', 'Invalid PimpBunny video ID');
      return id;
    },
    videoUrl(id) { return BASE + '/videos/' + this.validId(id) + '/'; },
    siteUrl(value, base = BASE) {
      const url = Park.url.site(this, value, base);
      return url && /^\/videos\/[a-zA-Z0-9_-]{2,200}\/?$/.test(url.pathname) ? url : null;
    },
    mediaUrl(value, base = BASE) {
      const url = Park.url.parse(value, base);
      if (!url || url.protocol !== 'https:') return '';
      // PimpBunny serves its thumbnails, previews, and streams from its own host.
      if (url.hostname !== 'pimpbunny.com' && !url.hostname.endsWith('.pimpbunny.com')) return '';
      return url.href;
    },
    async getPage(url) {
      const response = await this.http.get(url, { timeout: 30000 });
      if (response.status === 404) throw Park.error('NOT_FOUND', 'PimpBunny page not found');
      if (!response.ok) throw Park.error('HTTP', 'PimpBunny request failed', { status: response.status, url: response.url || url });
      if (response.body.length > MAX_PAGE_BYTES) throw Park.error('PARSE', 'PimpBunny page is too large');
      const finalUrl = response.url || url;
      return { html: response.body, doc: Park.html.parse(response.body), url: finalUrl };
    },
    async listing(url, req = {}) {
      const page = Math.max(1, Math.floor(Number(req.page) || 1));
      const target = req.cursor || (page > 1 ? url + (url.includes('?') ? '&' : '?') + 'page=' + page : url);
      const { doc, url: finalUrl } = await this.getPage(target);
      const items = [], seen = new Set();
      for (const link of doc.querySelectorAll('a[href*="/videos/"]')) {
        const parsed = this.siteUrl(link.getAttribute('href'), finalUrl);
        if (!parsed) continue;
        const id = parsed.pathname.split('/').filter(Boolean).pop();
        if (!id || seen.has(id)) continue;
        const card = link.closest('article,.video-card,.video-item,[class*="video-card"],[class*="VideoCard"]') || link;
        const image = card.querySelector('img');
        const title = Park.html.text(card.querySelector('h1,h2,h3,[class*="title"]')) ||
          image?.getAttribute('alt') || link.getAttribute('title') || Park.html.text(link);
        if (!title || title.length > 500) continue;
        const rawCover = image && (image.getAttribute('data-src') || image.getAttribute('data-original') || image.getAttribute('src'));
        const cover = rawCover ? this.mediaUrl(rawCover, finalUrl) : '';
        seen.add(id);
        items.push({ id, title: title.replace(/\s+/g, ' ').trim(), ...(cover ? { cover } : {}),
          coverAspect: 16 / 9, mediaKind: 'video', contentDomain: 'adult' });
      }
      const next = doc.querySelector('a[rel="next"][href],a[aria-label*="Next page"][href],a[class*="next"][href]');
      let cursor;
      if (next) { try { cursor = new URL(next.getAttribute('href'), finalUrl).href; } catch (_) {} }
      return { items, page, hasNext: Boolean(cursor) || items.length >= 30, cursor };
    },
    async feed(key, req = {}) {
      if (key !== 'latest') throw Park.error('CONFIG', 'Unknown PimpBunny feed');
      return this.listing(BASE + '/videos/', req);
    },
    async search(req = {}) {
      const keyword = String(req.keyword || '').trim();
      if (!keyword) return { items: [], page: 1, hasNext: false };
      return this.listing(BASE + '/search/' + encodeURIComponent(keyword) + '/', req);
    },
    async detail(value, preview) {
      const id = this.validId(value);
      const { doc, html, url } = await this.getPage(this.videoUrl(id));
      const title = Park.html.text(doc.querySelector('h1')) ||
        doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || preview?.title || doc.title;
      if (!title) throw Park.error('PARSE', 'Could not read PimpBunny video title');
      const coverRaw = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || preview?.cover || '';
      const cover = this.mediaUrl(coverRaw, url) || coverRaw;
      const description = doc.querySelector('meta[name="description"]')?.getAttribute('content') || '';
      const duration = Number(doc.querySelector('meta[property="video:duration"]')?.getAttribute('content')) || undefined;
      const videos = this.extractVideos(doc, html, url);
      return { id, title, cover, coverAspect: 16 / 9, description, url, duration,
        mediaKind: 'video', contentDomain: 'adult', videoCount: videos.length };
    },
    extractVideos(doc, html, pageUrl) {
      const results = [], seen = new Set();
      const add = (raw, label, poster) => {
        const url = this.mediaUrl(raw, pageUrl);
        if (!url || seen.has(url) || !/\.(?:mp4|m3u8|webm)(?:$|[?#])/i.test(url)) return;
        seen.add(url);
        const safePoster = poster ? this.mediaUrl(poster, pageUrl) : '';
        results.push({ url, label: label || (url.toLowerCase().includes('.m3u8') ? 'HLS' : 'Video'),
          headers: { Referer: pageUrl }, ...(safePoster ? { cover: safePoster } : {}) });
      };
      for (const video of doc.querySelectorAll('video')) {
        const poster = video.getAttribute('poster') || '';
        add(video.getAttribute('src') || video.getAttribute('data-src'), '', poster);
        for (const source of video.querySelectorAll('source[src],source[data-src]')) {
          add(source.getAttribute('src') || source.getAttribute('data-src'),
            source.getAttribute('label') || source.getAttribute('res'), poster);
        }
      }
      // Astro serializes server-rendered player props as escaped JSON in island attributes.
      const sourceText = String(html || doc.documentElement?.outerHTML || '')
        .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
        .replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
      const pattern = /https?:\/\/[^"'\s<>\\]+?\.(?:mp4|m3u8|webm)(?:\?[^"'\s<>\\]*)?/ig;
      let match;
      while ((match = pattern.exec(sourceText))) add(match[0]);
      return results;
    },
    async videos(value) {
      const id = this.validId(value);
      const { doc, html, url } = await this.getPage(this.videoUrl(id));
      const videos = this.extractVideos(doc, html, url);
      if (!videos.length) throw Park.error('UNSUPPORTED', 'PimpBunny did not expose a direct playable stream in the page HTML');
      return videos.map((video, index) => ({ ...video, quality: 0, preferred: index === 0 }));
    },
  });
})();

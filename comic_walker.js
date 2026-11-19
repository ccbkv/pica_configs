class ComicWalker extends ComicSource {
  name = "カドコミ";
  key = "comic_walker";
  version = "1.1.0";
  minAppVersion = "1.6.0";
  url =
    "https://raw.githubusercontent.com/ccbkv/pica_configs/refs/heads/master/comic_walker.js";

  api_base = "https://comic-walker.com/api";

  headers = {
    "User-Agent": "PicaComic/1.0",
    "Accept": "application/json",
    "Referer": "https://comic-walker.com/",
  };

  async request(path) {
    const response = await Network.get(`${this.api_base}${path}`, this.headers);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`ComicWalker request failed: HTTP ${response.status}`);
    }
    try {
      return JSON.parse(response.body);
    } catch (e) {
      throw new Error(`ComicWalker returned invalid JSON: HTTP ${response.status}`);
    }
  }

  toComic(item) {
    const tags = [];
    if (item.labelInfo?.name) tags.push(item.labelInfo.name);
    for (const label of item.internal?.labelNames || []) {
      if (!tags.includes(label)) tags.push(label);
    }
    return new Comic({
      id: item.code,
      title: item.title,
      subTitle: item.authors?.map((author) => author.name).join("・") || "",
      cover: item.thumbnail || item.bookCover || "",
      tags,
    });
  }

  explore = [
    {
      title: "カドコミ",
      type: "singlePageWithMultiPart",
      load: async () => {
        const [latest, ranking] = await Promise.all([
          this.request("/comics/new?offset=0&limit=40"),
          this.request("/ranking/hourly?limit=20&isNewSerialization=false&isCwOriginal=false"),
        ]);
        return {
          "今日の更新": (latest.resources || []).map((item) => this.toComic(item)),
          "人気作品": (ranking.result || []).map((item) => this.toComic(item)),
        };
      },
    },
  ];

  search = {
    load: async (keyword, _, page) => {
      const offset = (page - 1) * 20;
      const res = await this.request(
        `/search/keywords?keywords=${encodeURIComponent(keyword)}&sortBy=popularity&offset=${offset}&limit=20`,
      );
      const total = res.pagination?.total || 0;
      return {
        comics: (res.result || []).map((item) => this.toComic(item)),
        maxPage: Math.max(1, Math.ceil(total / 20)),
      };
    },
  };

  comic = {
    loadInfo: async (id) => {
      const res = await this.request(
        `/contents/details/work?workCode=${encodeURIComponent(id)}`,
      );
      const detail = res.work;
      const tags = new Map();

      for (const author of detail.authors || []) {
        if (!tags.has(author.role)) tags.set(author.role, []);
        tags.get(author.role).push(author.name);
      }
      if (detail.tags?.length) {
        tags.set("Tags", detail.tags.map((tag) => tag.name));
      }
      if (res.label?.name) tags.set("Label", [res.label.name]);

      const episodes = new Map();
      for (const episode of res.firstEpisodes?.result || []) {
        episodes.set(episode.id, episode);
      }
      for (const comic of res.comics?.result || []) {
        for (const episode of comic.episodes || []) {
          if (!episodes.has(episode.id)) episodes.set(episode.id, episode);
        }
      }
      for (const episode of res.latestEpisodes?.result || []) {
        if (!episodes.has(episode.id)) episodes.set(episode.id, episode);
      }

      const chapters = new Map();
      for (const [episodeId, episode] of episodes) {
        chapters.set(episodeId, episode.title);
      }

      return new ComicDetails({
        title: detail.title,
        subtitle: detail.authors?.map((author) => author.name).join("・") || "",
        cover: detail.thumbnail || detail.bookCover || "",
        description: detail.summary || "",
        tags,
        chapters,
        updateTime: detail.nextUpdateDateText,
        url: `https://comic-walker.com/detail/${detail.code}`,
        maxPage: chapters.size,
      });
    },

    loadEp: async (comicId, epId) => {
      const res = await this.request(
        `/contents/viewer?episodeId=${encodeURIComponent(epId)}&imageSizeType=width:1284`,
      );
      return {
        images: (res.manuscripts || []).map((manuscript) => {
          if (manuscript.drmMode !== "xor" || !manuscript.drmHash) {
            throw new Error("Unsupported ComicWalker image format");
          }
          return `${manuscript.drmImageUrl}&drm_hash=01${manuscript.drmHash}`;
        }),
      };
    },

    onImageLoad: (url) => {
      const match = url.match(/[?&]drm_hash=([^&]+)/);
      if (!match) throw new Error("Missing ComicWalker DRM hash");
      const drmHash = decodeURIComponent(match[1]);
      const cleanUrl = url
        .replace(/([?&])drm_hash=[^&]+(&)?/, (value, prefix, suffix) => {
          return suffix ? prefix : "";
        })
        .replace(/[?&]$/, "");

      const version = drmHash.slice(0, 2);
      if (version !== "01") throw new Error(`Unsupported DRM version: ${version}`);
      const keyPart = drmHash.slice(2);
      if (keyPart.length !== 16) throw new Error("Invalid ComicWalker DRM key");

      const key = [];
      for (let i = 0; i < 8; i++) {
        key.push(parseInt(keyPart.slice(i * 2, i * 2 + 2), 16));
      }
      const onResponseScript = `
        function onResponse(buffer) {
          var key = [${key.join(",")}];
          var view = new Uint8Array(buffer);
          for (var i = 0; i < view.length; i++) {
            view[i] ^= key[i % key.length];
          }
          return buffer;
        }
        onResponse;
      `;
      return {
        url: cleanUrl,
        headers: {
          "User-Agent": this.headers["User-Agent"],
          "Referer": "https://comic-walker.com/",
        },
        onResponse: async (buffer) => {
          return await compute(onResponseScript, buffer);
        },
      };
    },

    onClickTag: (namespace, tag) => {
      return {
        action: "search",
        keyword: tag,
        param: null,
      };
    },
  };
}

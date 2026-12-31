/** @type {import('./_venera_.js')} */

const HITOMI_ALL_LANGUAGE_CATEGORIES = [
    '全部最新', '无字/无对白',
    '中文', '日语', '英语', '韩语', '西班牙语', '法语', '德语', '俄语',
    '葡萄牙语', '意大利语', '泰语', '越南语', '印尼语',
    '波兰语', '土耳其语', '阿拉伯语', '荷兰语', '乌克兰语', '捷克语',
    '匈牙利语', '瑞典语', '芬兰语', '希腊语', '罗马尼亚语', '保加利亚语',
    '他加禄语', '丹麦语', '挪威语', '斯洛伐克语', '希伯来语', '波斯语',
    '印地语', '加泰罗尼亚语', '塞尔维亚语', '爱沙尼亚语', '冰岛语', '拉丁语',
    '阿尔巴尼亚语', '世界语', '缅甸语', '蒙古语', '宿务语', '爪哇语',
    '高棉语', '梵语',
]

const HITOMI_FILTER_LANGUAGES = [
    'all-全部语言',
    'chinese-中文',
    'japanese-日本語',
    'english-English',
    'korean-한국어',
    'textless narrative-无字',
    'spanish-Español',
    'french-Français',
    'german-Deutsch',
    'russian-Русский',
    'portuguese-Português',
    'italian-Italiano',
    'thai-ไทย',
    'vietnamese-Tiếng Việt',
    'indonesian-Bahasa Indonesia',
    'polish-Polski',
    'turkish-Türkçe',
    'arabic-العربية',
    'dutch-Nederlands',
    'ukrainian-Українська',
]

const HITOMI_FILTER_TYPES = [
    'all-全部类别',
    'doujinshi-同人志',
    'manga-漫画',
    'artistcg-画师CG',
    'gamecg-游戏CG',
    'imageset-图集',
    'anime-动画',
]

const HITOMI_FILTER_SORTS = [
    '0-上传日期',
    '1-发布日期',
    '2-热门 | 今天',
    '3-热门 | 一周',
    '4-热门 | 一个月',
    '5-热门 | 一年',
    '6-随机',
]

class HitomiComicSource extends ComicSource {
    name = "hitomi"
    key = "hitomi"
    version = "1.0.1"
    minAppVersion = "4.9.0"
    url = "https://raw.githubusercontent.com/ccbkv/pica_configs/refs/heads/master/hitomi.js"

    get baseDomain() {
        return 'gold-usergeneratedcontent.net'
    }

    get ltn() {
        return 'https://ltn.' + this.baseDomain
    }

    get headers() {
        return {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
            'Referer': 'https://hitomi.la/',
        }
    }

    cleanText(value) {
        return String(value || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
    }

    async get(url, headers = {}) {
        const res = await Network.get(url, { ...this.headers, ...headers })
        if (res.status !== 200) {
            const error = new Error('HTTP ' + res.status + ': ' + url)
            error.status = res.status
            throw error
        }
        return res.body
    }

    bytes(body) {
        if (Array.isArray(body) || body instanceof ArrayBuffer) {
            return new Uint8Array(body)
        }
        if (ArrayBuffer.isView(body)) {
            return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        }
        throw new Error('Binary response required. Update the app HTTP byte bridge.')
    }

    header(headers, name) {
        const key = Object.keys(headers || {}).find(k => k.toLowerCase() === name)
        const value = key == null ? '' : headers[key]
        return Array.isArray(value) ? value[0] : String(value)
    }

    // Ranges are byte offsets, not gallery offsets: 100 bytes = 25 IDs.
    async getBytes(url, range = null, headers = {}) {
        const res = await Network.fetchBytes('GET', url, {
            ...this.headers,
            ...headers,
            ...(range ? { Range: 'bytes=' + range[0] + '-' + range[1] } : {}),
        }, null)
        const contentRange = this.header(res.headers, 'content-range')
        if (res.status === 416 && range) {
            const match = /^bytes \*\/(\d+)$/.exec(contentRange)
            if (match && range[0] >= Number(match[1])) {
                return { bytes: new Uint8Array(0), total: Number(match[1]) }
            }
        }
        if (res.status !== 200 && res.status !== 206) {
            const error = new Error('HTTP ' + res.status + ': ' + url)
            error.status = res.status
            throw error
        }
        let bytes = this.bytes(res.body)
        if (res.status === 206) {
            const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange)
            if (!match || Number(match[2]) - Number(match[1]) + 1 !== bytes.length ||
                Number(match[2]) >= Number(match[3]) ||
                (range && (Number(match[1]) !== range[0] ||
                    Number(match[2]) !== Math.min(range[1], Number(match[3]) - 1)))) {
                throw new Error('Invalid Content-Range: ' + contentRange)
            }
            return { bytes, total: Number(match[3]) }
        }
        const total = bytes.length
        // Some servers ignore Range and return the entire file.
        if (range) bytes = bytes.slice(range[0], range[1] + 1)
        return { bytes, total }
    }

    decodeIds(bytes) {
        if (bytes.length % 4 !== 0) throw new Error('Invalid nozomi length')
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        const ids = []
        for (let i = 0; i < bytes.length; i += 4) {
            ids.push(view.getInt32(i, false))
        }
        return ids
    }

    async fetchComicData(url, page) {
        const start = (page - 1) * 100
        let data
        try {
            data = await this.getBytes(url, [start, start + 99])
        } catch (e) {
            if (e && e.status === 404) {
                return { comics: [], maxPage: 1 }
            }
            throw e
        }
        if (data.total % 4 !== 0) throw new Error('Invalid nozomi total length')
        return {
            comics: await this.comicsFromIds(this.decodeIds(data.bytes)),
            maxPage: Math.max(1, Math.ceil(data.total / 100)),
        }
    }

    async comicsFromIds(ids) {
        const comics = []
        for (let i = 0; i < ids.length; i += 5) {
            const batch = await Promise.all(ids.slice(i, i + 5).map(async id => {
                try {
                    return await this.getComicInfoBrief(String(id))
                } catch (e) {
                    // An index can still contain a gallery whose card returns 404.
                    if (e && e.status === 404) return null
                    throw e
                }
            }))
            comics.push(...batch.filter(comic => comic !== null))
        }
        return comics
    }

    _extractCoverUrl(doc) {
        const img = doc.querySelector('div.dj-img1 img') ||
            doc.querySelector('div.cg-img1 img') ||
            doc.querySelector('div.acg-img1 img') ||
            doc.querySelector('div.anime-img1 img') ||
            doc.querySelector('picture img')
        const dataSrc = img?.attributes['data-src'] || img?.attributes['src'] || ''
        if (dataSrc) {
            const clean = dataSrc.trim().replace(/^https?:/i, '')
            const slash = clean.indexOf('/', 2)
            if (slash > 0) {
                return ('https://atn.' + this.baseDomain + clean.slice(slash))
                    .replace('avifbigtn', 'webpbigtn')
                    .replace('avifsmallbigtn', 'webpbigtn')
                    .replace(/\.avif(?:$|\?)/i, '.webp')
            }
        }
        const source = doc.querySelector('div.dj-img1 > picture > source') ||
            doc.querySelector('div.cg-img1 > picture > source') ||
            doc.querySelector('picture > source')
        const srcset = source?.attributes['data-srcset'] || source?.attributes['srcset'] || ''
        if (srcset) {
            const first = srcset.split(',')[0].trim().split(/\s+/)[0]
            const clean = first.replace(/^https?:/i, '')
            const slash = clean.indexOf('/', 2)
            if (slash > 0) {
                return ('https://atn.' + this.baseDomain + clean.slice(slash))
                    .replace('avifbigtn', 'webpbigtn')
                    .replace('avifsmallbigtn', 'webpbigtn')
                    .replace(/\.avif(?:$|\?)/i, '.webp')
            }
        }
        return ''
    }

    async getComicInfoBrief(id) {
        const html = await this.get(this.ltn + '/galleryblock/' + id + '.html')
        const doc = new HtmlDocument(html)
        try {
            const title = doc.querySelector('h1.lillie > a')
            if (!title) throw new Error('Missing gallery title: ' + id)
            const href = title.attributes.href || ('/galleries/' + id + '.html')
            const link = href.startsWith('https://') ? href : 'https://hitomi.la' + href
            const artist = this.cleanText(doc.querySelector('div.artist-list a')?.text || 'N/A')
            const cover = this._extractCoverUrl(doc)
            let type = '', language = ''
            const tags = []
            const table = doc.querySelector('div.dj-content > table.dj-desc > tbody') ||
                doc.querySelector('div.dj-content > table.dj-desc')
            if (table) {
                for (const row of table.querySelectorAll('tr')) {
                    const cells = row.children
                    if (!cells || cells.length < 2) continue
                    const label = this.cleanText(cells[0]?.text)
                    if (label === 'Type') type = this.cleanText(cells[1].text)
                    else if (label === 'Language') language = this.cleanText(cells[1].text)
                    else if (label === 'Series') {
                        for (const a of row.querySelectorAll('td.series-list > ul > li > a')) {
                            const t = this.cleanText(a.text)
                            if (t && t !== 'N/A') tags.push(t)
                        }
                    } else if (label === 'Tags') {
                        for (const a of row.querySelectorAll('td.relatedtags > ul > li > a')) {
                            const t = this.cleanText(a.text)
                            if (t) tags.push(t)
                        }
                    }
                }
            }
            const subtitle = ['', 'N/A', 'Unknown', '未知'].includes(artist) ? '' : artist
            const comicData = {
                id: link,
                title: this.cleanText(title.text),
                subtitle,
                subTitle: subtitle,
                cover,
                tags,
                description: [type, language].filter(Boolean).join('    '),
                language,
            }
            return typeof Comic === 'function' ? new Comic(comicData) : comicData
        } finally {
            doc.dispose()
        }
    }

    galleryId(target) {
        const value = String(target || '').trim()
        if (/^\d+$/.test(value)) return value
        const match = /(\d+)\.html(?:[?#].*)?$/.exec(value)
        if (!match) throw new Error('Invalid gallery ID: ' + value)
        return match[1]
    }

    async getGallery(target) {
        const id = this.galleryId(target)
        const body = await this.get(this.ltn + '/galleries/' + id + '.js')
        return JSON.parse(body.slice(body.indexOf('{')).trim().replace(/;\s*$/, ''))
    }

    buildNozomiPath(area, tag, language, optionIndex) {
        const lang = encodeURIComponent(language || 'all')
        const orderby = optionIndex >= 2 && optionIndex <= 5 ? 'popular' : 'date'
        const orderbykey = ['', 'published', 'today', 'week', 'month', 'year'][optionIndex] || ''
        if (orderby === 'popular' || optionIndex === 1) {
            if (area === 'all') {
                return orderby + '/' + orderbykey + '-' + lang
            }
            return encodeURIComponent(area) + '/' + orderby + '/' + orderbykey + '/' +
                encodeURIComponent(tag) + '-' + lang
        }
        if (area === 'all') {
            return 'index-' + lang
        }
        return encodeURIComponent(area) + '/' + encodeURIComponent(tag) + '-' + lang
    }

    explore = [{
        title: 'hitomi',
        // App bridge reuses the original Dart bar, including order and language.
        // type: index / popular/today / popular/week / popular/month / popular/year
        // lang: -all / -chinese / -japanese / -english
        type: 'hitomi',
        load: async (page, type = 'index', lang = '-all') => {
            return this.fetchComicData(this.ltn + '/' + type + lang + '.nozomi', page)
        },
    }]

    category = {
        title: 'hitomi',
        key: 'hitomi',
        parts: [
            {
                name: '全部与无字',
                type: 'fixed',
                categories: ['全部最新', '无字/无对白'],
                itemType: 'category',
                categoryParams: ['language:all', 'language:textless narrative'],
            },
            {
                name: '类别',
                type: 'fixed',
                categories: ['同人志', '漫画', '画师CG', '游戏CG', '图集', '动画'],
                itemType: 'category',
                categoryParams: [
                    'type:doujinshi', 'type:manga', 'type:artistcg',
                    'type:gamecg', 'type:imageset', 'type:anime',
                ],
            },
            {
                name: '常用语言',
                type: 'fixed',
                categories: [
                    '中文', '日语', '英语', '韩语', '西班牙语', '法语', '德语',
                    '俄语', '葡萄牙语', '意大利语', '泰语', '越南语', '印尼语',
                ],
                itemType: 'category',
                categoryParams: [
                    'language:chinese', 'language:japanese', 'language:english',
                    'language:korean', 'language:spanish', 'language:french',
                    'language:german', 'language:russian', 'language:portuguese',
                    'language:italian', 'language:thai', 'language:vietnamese',
                    'language:indonesian',
                ],
            },
            {
                name: '更多语言',
                type: 'fixed',
                categories: [
                    '波兰语', '土耳其语', '阿拉伯语', '荷兰语', '乌克兰语', '捷克语',
                    '匈牙利语', '瑞典语', '芬兰语', '希腊语', '罗马尼亚语', '保加利亚语',
                    '他加禄语', '丹麦语', '挪威语', '斯洛伐克语', '希伯来语', '波斯语',
                    '印地语', '加泰罗尼亚语', '塞尔维亚语', '爱沙尼亚语', '冰岛语', '拉丁语',
                    '阿尔巴尼亚语', '世界语', '缅甸语', '蒙古语', '宿务语', '爪哇语',
                    '高棉语', '梵语',
                ],
                itemType: 'category',
                categoryParams: [
                    'language:polish', 'language:turkish', 'language:arabic',
                    'language:dutch', 'language:ukrainian', 'language:czech',
                    'language:hungarian', 'language:swedish', 'language:finnish',
                    'language:greek', 'language:romanian', 'language:bulgarian',
                    'language:tagalog', 'language:danish', 'language:norwegian',
                    'language:slovak', 'language:hebrew', 'language:persian',
                    'language:hindi', 'language:catalan', 'language:serbian',
                    'language:estonian', 'language:icelandic', 'language:latin',
                    'language:albanian', 'language:esperanto', 'language:burmese',
                    'language:mongolian', 'language:cebuano', 'language:javanese',
                    'language:khmer', 'language:sanskrit',
                ],
            },
            {
                name: '热门女性与通用标签',
                type: 'fixed',
                categories: [
                    '独一女主', '巨乳', '萝莉', '百合', '丝袜', '校服', '泳装',
                    '女仆', '扶他', 'NTR', '全彩', '无修正', '合集', '条漫', '连载系列',
                ],
                itemType: 'category',
                categoryParams: [
                    'female:sole female', 'female:big breasts', 'female:loli',
                    'female:yuri', 'female:stockings', 'female:schoolgirl uniform',
                    'female:swimsuit', 'female:maid', 'female:futanari',
                    'female:netorare', 'tag:full color', 'tag:uncensored',
                    'tag:anthology', 'tag:webtoon', 'tag:multi-work series',
                ],
            },
            {
                name: '热门男性标签',
                type: 'fixed',
                categories: ['独一男主', '正太', '伪娘', '耽美'],
                itemType: 'category',
                categoryParams: [
                    'male:sole male', 'male:shota', 'male:tomgirl', 'male:yaoi',
                ],
            },
        ],
        enableRankingPage: true,
    }

    _categoryRandom = new Map()

    categoryComics = {
        load: async (category, param, options, page) => {
            const term = String(param || '').toLowerCase().trim()
            const match = /^([a-z]+):(.+)$/.exec(term)
            if (!match) throw new Error('不合法的标签，请使用namespace:tag的格式')
            let namespace = match[1]
            if (namespace === 'parody') namespace = 'series'
            const value = match[2].replace(/_/g, ' ').trim()

            const option = parseInt(options?.[0] || '0', 10) || 0
            const secondOpt = String(options?.[1] || 'all').trim()

            let area, tag, language
            if (namespace === 'language') {
                language = value
                if (secondOpt && secondOpt !== 'all') {
                    area = 'type'
                    tag = secondOpt
                } else {
                    area = 'all'
                    tag = 'index'
                }
            } else {
                area = (namespace === 'female' || namespace === 'male') ? 'tag' : namespace
                tag = (area === 'tag' && namespace !== 'tag') ? (namespace + ':' + value) : value
                language = (secondOpt && secondOpt !== 'all') ? secondOpt : 'all'
            }

            const path = this.buildNozomiPath(area, tag, language, option)
            if (option !== 6) {
                return this.fetchComicData(this.ltn + '/' + path + '.nozomi', page)
            }

            // Shuffle once per category visit so subsequent pages keep the same order.
            const url = this.ltn + '/n/' + path + '.nozomi'
            if (page === 1 || !this._categoryRandom.has(url)) {
                const result = (async () => {
                    let raw
                    try {
                        raw = await this.getBytes(url)
                    } catch (e) {
                        if (e && e.status === 404) return []
                        throw e
                    }
                    const ids = this.decodeIds(raw.bytes)
                    for (let i = ids.length - 1; i > 0; i--) {
                        const j = Math.floor(Math.random() * (i + 1))
                        ;[ids[i], ids[j]] = [ids[j], ids[i]]
                    }
                    return ids
                })()
                this._categoryRandom.delete(url)
                this._categoryRandom.set(url, result)
                if (this._categoryRandom.size > 8) {
                    this._categoryRandom.delete(this._categoryRandom.keys().next().value)
                }
            }
            const pending = this._categoryRandom.get(url)
            let ids
            try {
                ids = await pending
            } catch (e) {
                if (this._categoryRandom.get(url) === pending) this._categoryRandom.delete(url)
                throw e
            }
            return {
                comics: await this.comicsFromIds(ids.slice((page - 1) * 25, page * 25)),
                maxPage: Math.max(1, Math.ceil(ids.length / 25)),
            }
        },
        optionList: [
            {
                label: '排序',
                options: HITOMI_FILTER_SORTS,
                notShowWhen: null,
                showWhen: null,
            },
            {
                label: '语言',
                options: HITOMI_FILTER_LANGUAGES,
                notShowWhen: HITOMI_ALL_LANGUAGE_CATEGORIES,
                showWhen: null,
            },
            {
                label: '类别',
                options: HITOMI_FILTER_TYPES,
                notShowWhen: null,
                showWhen: HITOMI_ALL_LANGUAGE_CATEGORIES,
            },
        ],
        ranking: {
            options: [
                'today-今日热门',
                'week-本周热门',
                'month-本月热门',
                'year-今年热门',
                'today/chinese-中文 · 今日',
                'week/chinese-中文 · 本周',
                'month/chinese-中文 · 本月',
                'year/chinese-中文 · 今年',
            ],
            load: async (option, page) => {
                const parts = String(option || 'today').split('/')
                const period = parts[0] || 'today'
                const lang = parts[1] || 'all'
                return this.fetchComicData(
                    this.ltn + '/popular/' + period + '-' + encodeURIComponent(lang) + '.nozomi',
                    page || 1
                )
            },
        },
    }

    _search = null

    search = {
        load: async (keyword, options, page) => {
            const language = options?.[0] || 'all'
            const typeOpt = options?.[1] || 'all'
            const sortOpt = parseInt(options?.[2] || '0', 10) || 0

            const parts = []
            const kw = String(keyword || '').trim()
            if (kw) parts.push(kw)
            if (typeOpt && typeOpt !== 'all' && !/\btype:/i.test(kw)) {
                parts.push('type:' + typeOpt)
            }
            if (language && language !== 'all' && !/\blanguage:/i.test(kw)) {
                parts.push('language:' + language.replace(/ /g, '_'))
            }
            const query = parts.join(' ').trim()
            const key = this.baseDomain + '\n' + query + '\n' + sortOpt

            if (page === 1 || this._search?.key !== key) {
                this._search = {
                    key,
                    result: new HitomiSearch(this, query, sortOpt).search(),
                }
            }
            const search = this._search
            let ids
            try {
                ids = await search.result
            } catch (e) {
                if (this._search === search) this._search = null
                throw e
            }
            return {
                comics: await this.comicsFromIds(ids.slice((page - 1) * 25, page * 25)),
                maxPage: Math.max(1, Math.ceil(ids.length / 25)),
            }
        },
        optionList: [
            {
                type: 'select',
                label: '语言',
                options: HITOMI_FILTER_LANGUAGES,
                default: 'all',
            },
            {
                type: 'select',
                label: '类别',
                options: HITOMI_FILTER_TYPES,
                default: 'all',
            },
            {
                type: 'select',
                label: '排序',
                options: HITOMI_FILTER_SORTS,
                default: '0',
            },
        ],
        enableTagsSuggestions: false,
    }

    comic = {
        loadInfo: async (target) => {
            const id = this.galleryId(target)
            const brief = await this.getComicInfoBrief(id)
            const g = await this.getGallery(id)
            const files = g.files || []
            const artists = (g.artists || []).map(a => a.artist)
            const groups = (g.groups || []).map(a => a.group)
            const tags = {
                Artists: artists.length ? artists : ['N/A'],
                Groups: groups.length ? groups : ['N/A'],
                Categories: [g.type || ''],
                Time: [g.date || ''],
                Languages: [g.language || ''],
                Tags: (g.tags || []).map(t => t.tag +
                    (t.female == '1' ? ' ♀' : '') + (t.male == '1' ? ' ♂' : '')),
                Series: (g.parodys || []).map(p => p.parody),
                Characters: (g.characters || []).map(c => c.character),
            }
            if (!tags.Series.length) tags.Series.push('N/A')
            const gg = new GG(this)
            await gg.getGg(id)
            const detailData = {
                title: g.japanese_title || g.title || brief.title,
                subtitle: brief.subTitle,
                subTitle: brief.subTitle,
                cover: brief.cover,
                tags,
                chapters: null,
                thumbnails: files.map(file => gg.urlFromHash(file, 'webpsmallsmalltn', 'webp')),
                recommend: await this.comicsFromIds(g.related || []),
                updateTime: g.date,
                url: brief.id,
                maxPage: files.length,
                pages: files.length,
            }
            const details = typeof ComicDetails === 'function' ? new ComicDetails(detailData) : detailData
            // PicaComic's parser reads subTitle; Venera's constructor uses subtitle.
            details.subTitle = brief.subTitle
            return details
        },
        loadEp: async (target, epId) => {
            const id = this.galleryId(target)
            const g = await this.getGallery(id)
            const gg = new GG(this)
            await gg.getGg(id)
            const images = (g.files || []).map(file => {
                if (file.haswebp !== 0) {
                    return gg.urlFromHash(file, 'webp', 'webp')
                }
                if (file.hasavif === 1) {
                    return gg.urlFromHash(file, 'avif', 'avif')
                }
                return gg.urlFromHash(file, 'images', null)
            })
            return { images }
        },
        onImageLoad: (url, comicId, epId) => ({ headers: this.headers }),
        onThumbnailLoad: (url) => ({ headers: this.headers }),
        onClickTag: (namespace, tag) => {
            if (tag === 'N/A' || namespace === 'Time') return null
            let keyword
            if (namespace === 'Tags') {
                if (tag.endsWith(' ♀')) keyword = 'female:' + tag.slice(0, -2)
                else if (tag.endsWith(' ♂')) keyword = 'male:' + tag.slice(0, -2)
                else keyword = 'tag:' + tag
            } else {
                const ns = {
                    Artists: 'artist', Groups: 'group', Categories: 'type',
                    Languages: 'language', Series: 'series', Characters: 'character',
                }[namespace]
                if (!ns) return null
                keyword = ns + ':' + tag
            }
            return { page: 'search', attributes: { keyword: keyword.replace(/ /g, '_') } }
        },
        idMatch: '^\\d+$',
        enableTagsTranslate: true,
        link: {
            domains: ['hitomi.la'],
            linkToId: (url) => {
                const match = /(\d+)\.html(?:[?#].*)?$/.exec(url)
                return match ? match[1] : null
            },
        },
    }
}

class HitomiSearch {
    constructor(source, keyword, sortOption = 0) {
        this.source = source
        this.keyword = keyword
        this.sortOption = sortOption
        this.tagIndexVersion = null
        this.nozomiExtension = '.nozomi'
        this.indexDir = 'galleriesindex'
        this.galleriesIndexDir = 'galleriesindex'
        this.languagesIndexDir = 'languagesindex'
        this.nozomiUrlIndexDir = 'nozomiurlindex'
        this.rangeCache = new Map()
    }

    sanitize(input) {
        return String(input || '').replace(/[\/#]/g, '')
    }

    async search() {
        const positive = [], negative = [], languages = []
        let sortOption = this.sortOption

        for (let raw of String(this.keyword || '').toLowerCase().trim().split(/\s+/).filter(Boolean)) {
            let term = raw.replace(/_/g, ' ')
            if (term.startsWith('parody:')) term = 'series:' + term.slice('parody:'.length)
            else if (term.startsWith('-parody:')) term = '-series:' + term.slice('-parody:'.length)

            // Parse inline hitomi.la sort directives if user typed them
            if (term === 'orderby:datepublished' || term === 'orderbykey:published') {
                sortOption = 1; continue
            }
            if (term === 'orderbykey:today') { sortOption = 2; continue }
            if (term === 'orderbykey:week') { sortOption = 3; continue }
            if (term === 'orderbykey:month') { sortOption = 4; continue }
            if (term === 'orderbykey:year') { sortOption = 5; continue }
            if (term === 'orderby:random' || term === 'orderbydirection:random') {
                sortOption = 6; continue
            }
            if (term.startsWith('orderby:') || term.startsWith('sortby:') ||
                term.startsWith('orderbykey:') || term.startsWith('orderbydirection:')) {
                continue
            }

            if (term.startsWith('-')) negative.push(term.slice(1))
            else if (term.startsWith('language:')) languages.push(term)
            else positive.push(term)
        }

        const needIndex = positive.some(t => !t.includes(':')) || negative.some(t => !t.includes(':'))
        if (needIndex) {
            await this.getTagIndexVersion()
        }

        // Fast path: single namespace term (or none) + at most 1 language + no negative terms
        if (negative.length === 0 && languages.length <= 1 && positive.length <= 1 &&
            (positive.length === 0 || positive[0].includes(':'))) {
            const lang = languages.length === 1
                ? languages[0].slice('language:'.length)
                : 'all'
            let area = 'all', tag = 'index'
            if (positive.length === 1) {
                const colon = positive[0].indexOf(':')
                const ns = positive[0].slice(0, colon)
                const val = positive[0].slice(colon + 1)
                if (ns === 'female' || ns === 'male') {
                    area = 'tag'
                    tag = positive[0]
                } else {
                    area = ns
                    tag = val
                }
            }
            const path = this.source.buildNozomiPath(area, tag, lang, sortOption === 6 ? 0 : sortOption)
            const ids = await this.getGalleryIdsFromRawNozomiPath(path)
            if (sortOption === 6) this.shuffle(ids)
            return ids
        }

        let results
        const primaryLang = languages.length === 1
            ? languages[0].slice('language:'.length)
            : 'all'

        if (languages.length === 1 && positive.length === 1 && positive[0].includes(':')) {
            results = await this.getGalleryIdsForTermAndLanguage(
                positive.shift(), languages.shift().slice('language:'.length))
        } else {
            const first = positive.shift() || languages.shift()
            results = first ? await this.getGalleryIdsForQuery(first) :
                await this.getGalleryIdsFromNozomi(null, 'index', 'all')
        }

        for (const term of [...positive, ...languages]) {
            const ids = await this.getGalleryIdsForQuery(term)
            const next = []
            let p1 = 0, p2 = 0
            while (p1 < ids.length && p2 < results.length) {
                if (ids[p1] > results[p2]) p1++
                else if (ids[p1] < results[p2]) p2++
                else {
                    next.push(results[p2])
                    p1++
                    p2++
                }
            }
            results = next
        }

        for (const term of negative) {
            const ids = await this.getGalleryIdsForQuery(term)
            const next = []
            let p1 = 0
            // Preserve unmatched IDs and the tail; never read after advancing past the end.
            for (const id of results) {
                while (p1 < ids.length && ids[p1] > id) p1++
                if (p1 === ids.length || ids[p1] !== id) next.push(id)
            }
            results = next
        }

        if (results.length > 1) {
            if (sortOption >= 1 && sortOption <= 5) {
                const sortPath = this.source.buildNozomiPath('all', 'index', primaryLang, sortOption)
                const ordered = await this.getGalleryIdsFromRawNozomiPath(sortPath)
                if (ordered.length > 0) {
                    const matched = new Set(results)
                    const reordered = []
                    for (const id of ordered) {
                        if (matched.has(id)) {
                            reordered.push(id)
                            matched.delete(id)
                        }
                    }
                    // For date/published, append any remaining items; for popular, keep ranked items first.
                    if (sortOption === 1 && matched.size > 0) {
                        for (const id of results) {
                            if (matched.has(id)) reordered.push(id)
                        }
                    }
                    results = reordered
                }
            } else if (sortOption === 6) {
                this.shuffle(results)
            }
        }
        return results
    }

    shuffle(ids) {
        for (let i = ids.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[ids[i], ids[j]] = [ids[j], ids[i]]
        }
    }

    async getTagIndexVersion() {
        this.tagIndexVersion = String(await this.source.get(this.source.ltn +
            '/galleriesindex/version?_=' + Math.floor(Date.now() / 1000))).trim()
        if (!/^\d+$/.test(this.tagIndexVersion)) throw new Error('Invalid index version')
    }

    async getGalleryIdsFromRawNozomiPath(path) {
        const url = this.source.ltn + '/n/' + path + this.nozomiExtension
        try {
            return this.source.decodeIds((await this.source.getBytes(url)).bytes)
        } catch (e) {
            if (e && e.status === 404) return []
            throw e
        }
    }

    async getGalleryIdsFromNozomi(area, tag, language) {
        const path = (area == null ? '' : encodeURIComponent(area) + '/') +
            encodeURIComponent(tag) + '-' + encodeURIComponent(language)
        return this.getGalleryIdsFromRawNozomiPath(path)
    }

    async getGalleryIdsForQuery(query) {
        query = query.replace(/_/g, ' ')
        if (query.includes(':')) return this.getGalleryIdsForTermAndLanguage(query, 'all')
        const key = this.hashTerm(this.sanitize(query))
        const node = await this.getNodeAtAddress('galleries', 0)
        const data = await this.bSearch('galleries', key, node)
        return data == null ? [] : this.getGalleryIdsFromData(data)
    }

    getGalleryIdsForTermAndLanguage(term, language) {
        const colon = term.indexOf(':')
        const ns = term.slice(0, colon)
        let tag = term.slice(colon + 1)
        let area = ns
        if (ns === 'female' || ns === 'male') {
            area = 'tag'
            tag = term
        } else if (ns === 'language') {
            area = null
            language = tag
            tag = 'index'
        }
        return this.getGalleryIdsFromNozomi(area, tag, language)
    }

    hashTerm(term) {
        return this.source.bytes(Convert.sha256(Convert.encodeUtf8(term))).slice(0, 4)
    }

    async getUrlAtRange(url, range) {
        const key = url + ':' + range.join('-')
        if (this.rangeCache.has(key)) return this.rangeCache.get(key)
        const result = await this.source.getBytes(url, range, {
            'Referer': 'https://hitomi.la/search.html',
            'Origin': 'https://hitomi.la',
        })
        if (result.bytes.length !== range[1] - range[0] + 1) {
            throw new Error('Truncated index data')
        }
        this.rangeCache.set(key, result.bytes)
        return result.bytes
    }

    async getNodeAtAddress(field, address) {
        const url = this.source.ltn + '/' + this.indexDir + '/' +
            field + '.' + this.tagIndexVersion + '.index'
        return this.decodeNodeData(await this.getUrlAtRange(url, [address, address + 463]))
    }

    decodeNodeData(bytes) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        let pos = 0
        const int32 = () => {
            const value = view.getInt32(pos, false)
            pos += 4
            return value
        }
        const uint64 = () => {
            const value = view.getUint32(pos, false) * 0x100000000 +
                view.getUint32(pos + 4, false)
            pos += 8
            if (!Number.isSafeInteger(value)) throw new Error('Index offset exceeds JS precision')
            return value
        }
        const numberOfKeys = int32()
        if (numberOfKeys < 0 || numberOfKeys > 16) throw new Error('Invalid key count')
        const keys = []
        for (let i = 0; i < numberOfKeys; i++) {
            const size = int32()
            if (size <= 0 || size > 32 || pos + size > bytes.length) {
                throw new Error('Invalid index key')
            }
            keys.push(bytes.slice(pos, pos + size))
            pos += size
        }
        const numberOfDatas = int32()
        if (numberOfDatas !== numberOfKeys) throw new Error('Invalid index data count')
        const data = []
        for (let i = 0; i < numberOfDatas; i++) data.push([uint64(), int32()])
        const subNodeAddresses = []
        // Keep all 17 child slots, including zeroes; their positions match the keys.
        for (let i = 0; i < 17; i++) subNodeAddresses.push(uint64())
        return { keys, data, subNodeAddresses }
    }

    async bSearch(field, key, node) {
        const visited = new Set()
        while (node && node.keys.length) {
            let where = 0
            for (; where < node.keys.length; where++) {
                const other = node.keys[where]
                let cmp = 0
                for (let i = 0; i < Math.min(key.length, other.length); i++) {
                    if (key[i] !== other[i]) {
                        cmp = key[i] < other[i] ? -1 : 1
                        break
                    }
                }
                if (cmp === 0) cmp = key.length - other.length
                if (cmp === 0) return node.data[where]
                if (cmp < 0) break
            }
            const address = node.subNodeAddresses[where]
            if (!address) return null
            if (visited.has(address)) throw new Error('Cyclic index node')
            visited.add(address)
            node = await this.getNodeAtAddress(field, address)
        }
        return null
    }

    async getGalleryIdsFromData(data) {
        const [offset, length] = data
        if (length <= 0 || length > 100000000) throw new Error('Invalid index data length')
        const url = this.source.ltn + '/' + this.galleriesIndexDir +
            '/galleries.' + this.tagIndexVersion + '.data'
        const bytes = await this.getUrlAtRange(url, [offset, offset + length - 1])
        if (bytes.length < 4) throw new Error('Missing gallery count')
        const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(0, false)
        if (count < 0 || count > 10000000 || bytes.length !== count * 4 + 4) {
            throw new Error('Invalid gallery data')
        }
        return this.source.decodeIds(bytes.subarray(4))
    }
}

class GG {
    constructor(source) {
        this.source = source
        this.numbers = new Set()
        this.initialG = 0
        this.b = null
    }

    static cache = null

    mm(g) {
        return this.numbers.has(Number(g)) ? (this.initialG ^ 1) : this.initialG
    }

    static s(hash) {
        const match = /(..)(.)$/.exec(hash)
        return match ? parseInt(match[2] + match[1], 16).toString(10) : ''
    }

    async getGg(galleryId) {
        const domain = this.source.baseDomain
        // Cache gg.js for 10 minutes (aligned with official common.js periodic refresh)
        if (GG.cache && GG.cache.domain === domain && Date.now() - GG.cache.time < 600000) {
            this.numbers = GG.cache.numbers
            this.initialG = GG.cache.initialG
            this.b = GG.cache.b
            return
        }
        const body = await this.source.get(this.source.ltn + '/gg.js?_=' + Date.now(), {
            'Referer': 'https://hitomi.la/reader/' + galleryId + '.html',
        })
        const b = /b:\s*'(\d+)\/?'/.exec(body)
        const initial = /var\s+o\s*=\s*(\d+)/.exec(body)
        if (!b || !initial) throw new Error('Invalid gg.js')
        const nums = new Set()
        const re = /case\s+(\d+)\s*:/g
        let m
        while ((m = re.exec(body)) !== null) {
            nums.add(Number(m[1]))
        }
        this.numbers = nums
        this.b = b[1]
        this.initialG = Number(initial[1])
        GG.cache = {
            domain, time: Date.now(), numbers: this.numbers,
            b: this.b, initialG: this.initialG,
        }
    }

    subdomainFromUrl(url, base, dir) {
        let retval = ''
        if (!base) {
            if (dir === 'webp') retval = 'w'
            else if (dir === 'avif') retval = 'a'
        }
        const match = /\/[0-9a-f]{61}([0-9a-f]{2})([0-9a-f])/.exec(url)
        if (!match) return retval || 'a'
        const g = parseInt(match[2] + match[1], 16)
        const m = this.mm(g)
        if (base) {
            return String.fromCharCode(97 + m) + base
        }
        return (retval || 'w') + (1 + m)
    }

    fullPathFromHash(hash) {
        return this.b + '/' + GG.s(hash) + '/' + hash
    }

    realFullPathFromHash(hash) {
        const match = /(..)(.)$/.exec(hash)
        if (!match) throw new Error('Invalid image hash')
        return match[2] + '/' + match[1] + '/' + hash
    }

    urlFromUrl(url, base, dir) {
        return url.replace('https://', 'https://' + this.subdomainFromUrl(url, base, dir) + '.')
    }

    urlFromHash(image, dir, ext) {
        if (ext == null) {
            if (dir == null) dir = image.name.split('.').pop()
            ext = dir
        }
        if (dir == null) dir = 'images'
        if (dir.includes('small')) {
            return this.urlFromUrl('https://' + this.source.baseDomain + '/' + dir +
                '/' + this.realFullPathFromHash(image.hash) + '.' + ext, 'tn', dir)
        }
        const pathDir = (dir === 'webp' || dir === 'avif') ? '' : (dir + '/')
        return this.urlFromUrl('https://' + this.source.baseDomain + '/' +
            pathDir + this.fullPathFromHash(image.hash) + '.' + ext, null, dir)
    }
}

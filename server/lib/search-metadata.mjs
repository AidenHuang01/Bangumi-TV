// MacCMS type IDs differ across catalogues. Use the category name, never
// a provider-specific number, to place each result in a single filter.
const animeSources = new Set(['AGE', '7sefun', 'ezdmw', 'DM84']);

function categoryFor(type, title, provider) {
  // Some sources label extras as movies and only distinguish them in the title.
  if (/解说|解說|影评|影評|影视剪辑/.test(type) || /(?:电影解说|影视解说|電影解說|影視解說|[【\[（(]解[说說])/.test(title)) return '解说';
  if (/预告|預告|花絮|特辑|特輯|幕后|幕後/.test(type) || /预告片|預告片|[【\[（(](?:预告|預告|花絮|幕后|幕後)/.test(title)) return '预告 / 花絮';
  if (/短剧|短劇|微短/.test(type)) return '短剧';
  if (/纪录|紀錄|记录片|記錄片/.test(type)) return '纪录片';
  if (/综艺|綜藝|真人秀|晚会|晚會/.test(type)) return '综艺';
  if (/动漫|動畫|动画|動漫|番剧|番劇|卡通/.test(type)) return '动漫';
  if (/电影|電影|片$|^(剧情|动作|爱情|喜剧|科幻|恐怖|奇幻|悬疑|惊悚|冒险|战争|犯罪)$/.test(type)) return '电影';
  if (/[剧劇]集|[剧劇]$|电视剧|電視劇|连续剧|連續劇/.test(type)) return '剧集';
  if (/^(体育|体育赛事|音乐|演唱会|赛事|其他)/.test(type)) return '其他';
  if (animeSources.has(provider) || /剧场版|劇場版/.test(title)) return '动漫';
  if (/第[一二三四五六七八九十百零〇两\d]+季|\bSeason\s*\d+\b|\bS\d{1,2}(?:E\d+)?\b/i.test(title)) return '剧集';
  return '未分类';
}

export function searchMetadata(item, provider) {
  const type = typeof item.typeName === 'string' ? item.typeName.trim() : '';
  const label = /^[\p{L}\d· -]{1,24}$/u.test(type) ? type : '';
  const year = typeof item.year === 'string' || typeof item.year === 'number' ? String(item.year).trim() : '';
  const category = categoryFor(label, item.title, provider);
  return { category, ...(label && label !== category ? { typeName: label } : {}),
    ...(/^(?:18|19|20)\d{2}$/.test(year) ? { year } : {}) };
}

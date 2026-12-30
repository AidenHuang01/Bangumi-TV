// Shared with the phone controller. Keep ES5 syntax for the Tizen web engine.
(function () {
  'use strict';
  window.BangumiSearch = {
    caption: function (item) {
      return [item.category, item.typeName, item.year, item.provider].filter(Boolean).join(' · ');
    },
    filters: function (bar, list, items) {
      bar.textContent = '';
      var counts = Object.create(null);
      items.forEach(function (item) {
        var name = item.category || '未分类';
        counts[name] = (counts[name] || 0) + 1;
      });
      var names = Object.keys(counts);
      if (names.length < 2) return;
      var order = ['电影', '剧集', '动漫', '综艺', '纪录片', '短剧', '解说', '预告 / 花絮', '其他', '未分类'];
      names.sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
      // Keep one card per source and reuse its image and original selection ID.
      var cards = Array.prototype.slice.call(list.children);
      var buttons = ['全部'].concat(names).map(function (name, index) {
        var button = document.createElement('button');
        button.type = 'button';
        button.textContent = name + ' ' + (index ? counts[name] : items.length);
        button.setAttribute('aria-pressed', String(index === 0));
        button.onclick = function () {
          buttons.forEach(function (other) {
            other.setAttribute('aria-pressed', String(other === button));
          });
          cards.forEach(function (card, i) {
            card.hidden = index !== 0 && (items[i].category || '未分类') !== name;
          });
        };
        bar.appendChild(button);
        return button;
      });
    }
  };
}());

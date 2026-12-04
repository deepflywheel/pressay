/**
 * Minimal Intl polyfill for the HarmonyOS bundle (loaded by metro.harmony.config.js before the main module).
 *
 * Neither RNOH's Hermes nor the HarmonyOS system JSVM ships Intl. Only what the app and its dependencies actually
 * use is implemented here:
 * - DateTimeFormat: system locale (resolvedOptions().locale) and dateStyle / timeStyle formatting;
 * - getCanonicalLocales: BCP 47 validation of speech language hints;
 * - NumberFormat: decimal places and grouping separators for HeroUI numeric display.
 * Segmenter and ListFormat are not provided: callers already take their own fallback paths for "missing in Hermes".
 * Environments with native Intl (iOS / Android) never load this file.
 */
(function installIntl(global) {
  if (typeof global.Intl === 'object' && global.Intl !== null) return;

  var TAG = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/;
  var cachedSystemLocale = null;

  /** The system locale comes from PressayMobileRuntime.getConstants().systemLocale; en-US if unavailable. */
  function systemLocale() {
    if (cachedSystemLocale) return cachedSystemLocale;
    try {
      var proxy = global.__turboModuleProxy || global.nativeModuleProxy;
      var runtime =
        typeof proxy === 'function'
          ? proxy('PressayMobileRuntime')
          : proxy && proxy.PressayMobileRuntime;
      var locale = runtime && runtime.getConstants && runtime.getConstants().systemLocale;
      if (typeof locale === 'string' && TAG.test(locale)) cachedSystemLocale = canonical(locale);
    } catch (_error) {
      // The native runtime is not up yet: use the default this time and try again next time.
    }
    return cachedSystemLocale || 'en-US';
  }

  function canonical(tag) {
    if (typeof tag !== 'string' || !TAG.test(tag))
      throw new RangeError('Incorrect locale information provided');
    return tag
      .split('-')
      .map(function (part, index) {
        if (index === 0) return part.toLowerCase();
        if (part.length === 2) return part.toUpperCase();
        if (part.length === 4) return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        return part.toLowerCase();
      })
      .join('-');
  }

  function pickLocale(locales) {
    var list = locales === undefined ? [] : Array.isArray(locales) ? locales : [locales];
    return list.length > 0 ? canonical(list[0]) : systemLocale();
  }

  function pad(value) {
    return value < 10 ? '0' + value : String(value);
  }

  var EN_MONTHS = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];

  var EN_MONTHS_LONG = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];

  function DateTimeFormat(locales, options) {
    if (!(this instanceof DateTimeFormat)) return new DateTimeFormat(locales, options);
    this._locale = pickLocale(locales);
    this._options = options || {};
  }
  DateTimeFormat.prototype.resolvedOptions = function () {
    var offset = -new Date().getTimezoneOffset();
    return {
      locale: this._locale,
      calendar: 'gregory',
      numberingSystem: 'latn',
      timeZone:
        'UTC' +
        (offset >= 0 ? '+' : '-') +
        pad(Math.floor(Math.abs(offset) / 60)) +
        ':' +
        pad(Math.abs(offset) % 60),
    };
  };
  DateTimeFormat.prototype.format = function (value) {
    var date = value === undefined ? new Date() : new Date(value);
    if (isNaN(date.getTime())) return 'Invalid Date';
    var options = this._options;
    // Explicit fields (month / day without year: "December 4", "12月4日") versus a whole date.
    var fields = options.year || options.month || options.day;
    var wantDate =
      options.dateStyle || fields || !(options.timeStyle || options.hour || options.minute);
    var wantTime = options.timeStyle || options.hour || options.minute;
    var chinese = this._locale.indexOf('zh') === 0;
    var parts = [];
    if (wantDate) {
      var withYear = !fields || options.year;
      var month = date.getMonth();
      var day = date.getDate();
      if (fields && options.month === 'numeric' && !chinese) {
        parts.push(month + 1 + '/' + day + (withYear ? '/' + date.getFullYear() : ''));
      } else if (chinese) {
        parts.push((withYear ? date.getFullYear() + '年' : '') + (month + 1) + '月' + day + '日');
      } else {
        var name = options.month === 'long' ? EN_MONTHS_LONG[month] : EN_MONTHS[month];
        parts.push(name + ' ' + day + (withYear ? ', ' + date.getFullYear() : ''));
      }
    }
    if (wantTime) {
      var hours = date.getHours();
      parts.push(
        chinese
          ? pad(hours) + ':' + pad(date.getMinutes())
          : (hours % 12 || 12) + ':' + pad(date.getMinutes()) + ' ' + (hours < 12 ? 'AM' : 'PM'),
      );
    }
    return parts.join(chinese ? ' ' : ', ');
  };
  DateTimeFormat.supportedLocalesOf = function (locales) {
    return getCanonicalLocales(locales);
  };

  function NumberFormat(locales, options) {
    if (!(this instanceof NumberFormat)) return new NumberFormat(locales, options);
    this._locale = pickLocale(locales);
    this._options = options || {};
  }
  NumberFormat.prototype.resolvedOptions = function () {
    return {
      locale: this._locale,
      numberingSystem: 'latn',
      style: this._options.style || 'decimal',
    };
  };
  NumberFormat.prototype.format = function (value) {
    var options = this._options;
    var number = Number(value);
    if (!isFinite(number)) return String(number);
    var percent = options.style === 'percent';
    if (percent) number *= 100;
    var maximum =
      options.maximumFractionDigits !== undefined ? options.maximumFractionDigits : percent ? 0 : 3;
    var minimum =
      options.minimumFractionDigits !== undefined
        ? Math.min(options.minimumFractionDigits, Math.max(maximum, options.minimumFractionDigits))
        : 0;
    var text = number.toFixed(Math.max(maximum, minimum));
    if (maximum > minimum && text.indexOf('.') >= 0) {
      text = text.replace(/0+$/, '');
      var digits = text.split('.')[1] || '';
      while (digits.length < minimum) digits += '0';
      text = text.split('.')[0] + (digits ? '.' + digits : '');
    }
    var sign = text.charAt(0) === '-' ? '-' : '';
    var body = sign ? text.slice(1) : text;
    var integer = body.split('.')[0];
    var fraction = body.split('.')[1];
    if (options.useGrouping !== false) integer = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return sign + integer + (fraction ? '.' + fraction : '') + (percent ? '%' : '');
  };
  NumberFormat.supportedLocalesOf = function (locales) {
    return getCanonicalLocales(locales);
  };

  function getCanonicalLocales(locales) {
    if (locales === undefined) return [];
    var list = Array.isArray(locales) ? locales : [locales];
    var seen = [];
    for (var i = 0; i < list.length; i++) {
      var tag = canonical(list[i]);
      if (seen.indexOf(tag) < 0) seen.push(tag);
    }
    return seen;
  }

  global.Intl = {
    DateTimeFormat: DateTimeFormat,
    NumberFormat: NumberFormat,
    getCanonicalLocales: getCanonicalLocales,
  };

  // Without Intl the engine's own Date / Number toLocale*String return "dateFormat not implemented" or ignore the
  // locale: route them through the formatters above, as engines with Intl do.
  function withDefaults(options, date, time) {
    var given = options || {};
    var hasDate = given.dateStyle || given.year || given.month || given.day;
    var hasTime = given.timeStyle || given.hour || given.minute;
    if (hasDate || hasTime) return given;
    var filled = {};
    for (var key in given) filled[key] = given[key];
    if (date) filled.dateStyle = 'medium';
    if (time) filled.timeStyle = 'short';
    return filled;
  }
  Date.prototype.toLocaleString = function (locales, options) {
    return new DateTimeFormat(locales, withDefaults(options, true, true)).format(this);
  };
  Date.prototype.toLocaleDateString = function (locales, options) {
    return new DateTimeFormat(locales, withDefaults(options, true, false)).format(this);
  };
  Date.prototype.toLocaleTimeString = function (locales, options) {
    return new DateTimeFormat(locales, withDefaults(options, false, true)).format(this);
  };
  Number.prototype.toLocaleString = function (locales, options) {
    return new NumberFormat(locales, options).format(this);
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

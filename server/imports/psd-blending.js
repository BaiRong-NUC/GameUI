// Component values are straight (unpremultiplied) 8-bit RGB.
const overlay = (back, front) =>
  back <= 127.5 ? (2 * back * front) / 255 : 255 - (2 * (255 - back) * (255 - front)) / 255;
const dodge = (b, s) => (b === 0 ? 0 : Math.min(255, (255 * b) / (255 - s)));
const burn = (b, s) => (b === 255 ? 255 : 255 - Math.min(255, (255 * (255 - b)) / s));
const vivid = (b, s) => (s < 128 ? burn(b, 2 * s) : dodge(b, 2 * s - 255));
export const blendChannels = new Map(
  Object.entries({
    multiply: (b, s) => (b * s) / 255,
    screen: (b, s) => b + s - (b * s) / 255,
    overlay,
    'hard light': (b, s) => overlay(s, b),
    darken: Math.min,
    lighten: Math.max,
    difference: (b, s) => Math.abs(b - s),
    exclusion: (b, s) => b + s - (2 * b * s) / 255,
    subtract: (b, s) => Math.max(0, b - s),
    divide: (b, s) => (s === 0 ? 255 : Math.min(255, (255 * b) / s)),
    'linear dodge': (b, s) => Math.min(255, b + s),
    'linear burn': (b, s) => Math.max(0, b + s - 255),
    'linear light': (b, s) => Math.max(0, Math.min(255, b + 2 * s - 255)),
    'pin light': (b, s) => (s < 128 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 255)),
    'color dodge': dodge,
    'color burn': burn,
    'vivid light': vivid,
    'hard mix': (b, s) => (vivid(b, s) < 128 ? 0 : 255),
    'soft light': (b, s) => {
      const d = b / 255,
        f = s / 255;
      const lift = d <= 0.25 ? ((16 * d - 12) * d + 4) * d : Math.sqrt(d);
      return 255 * (f <= 0.5 ? d - (1 - 2 * f) * d * (1 - d) : d + (2 * f - 1) * (lift - d));
    }
  })
);

function levels(value, channel) {
  if (!channel) return value;
  const { shadowInput, highlightInput, shadowOutput, highlightOutput, midtoneInput } = channel;
  const t = Math.max(
    0,
    Math.min(1, (value - shadowInput) / Math.max(1, highlightInput - shadowInput))
  );
  return shadowOutput + (highlightOutput - shadowOutput) * t ** (1 / midtoneInput);
}

export function adjustmentChannel(adjustment) {
  switch (adjustment.type) {
    case 'hue/saturation': {
      const { hue = 0, saturation = 0, lightness = 0 } = adjustment.master ?? {};
      const selective = ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'].some(key => {
        const range = adjustment[key];
        return range && (range.hue || range.saturation || range.lightness);
      });
      if (adjustment.colorize || selective || lightness || saturation > 0 || (hue && saturation !== -100)) return null;
      return (v, _c, _luminance, midrange) => v + (midrange - v) * (-saturation / 100);
    }
    case 'invert':
      return (value) => 255 - value;
    case 'threshold':
      return (_value, _c, luminance) => (luminance >= (adjustment.level ?? 128) ? 255 : 0);
    case 'posterize': {
      const steps = Math.max(2, adjustment.levels ?? 4);
      return (value) =>
        (Math.min(steps - 1, Math.floor((value * steps) / 256)) * 255) / (steps - 1);
    }
    case 'levels': {
      const channels = adjustment.channels ?? [];
      const tables = [1, 2, 3].map((c) =>
        Uint8ClampedArray.from({ length: 256 }, (_, value) =>
          levels(levels(value, channels[c]), channels[0])
        )
      );
      return (value, c) => tables[c][value];
    }
    case 'curves': {
      const tables = [0, 1, 2, 3].map((c) => {
        if (adjustment.values?.[c]?.length === 256) return adjustment.values[c];
        const points = adjustment.channels?.[c];
        if (!points?.length) return undefined;
        if (points.length !== 2 || points[0].input >= points[1].input) return null;
        const [a, b] = points;
        return Uint8ClampedArray.from(
          { length: 256 },
          (_, v) =>
            a.output +
            (b.output - a.output) * Math.min(1, Math.max(0, (v - a.input) / (b.input - a.input)))
        );
      });
      if (tables.includes(null)) return null;
      return (v, c) => {
        const rgb = tables[c + 1]?.[v] ?? v;
        return tables[0]?.[rgb] ?? rgb;
      };
    }
    default:
      return null;
  }
}

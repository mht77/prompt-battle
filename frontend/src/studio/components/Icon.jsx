const PATHS = {
  menu: 'M3 6h14M3 10h14M3 14h14',
  plus: 'M10 4v12M4 10h12',
  close: 'M5 5l10 10M15 5L5 15',
  save: 'M10 3v10M6 9l4 4 4-4M4 17h12',
  copy: 'M8 8h9v9H8zM12 8V3H3v9h5',
  retry: 'M16 8a6.5 6.5 0 1 0 .5 3M16 3v5h-5',
  reference: 'M3 3h9v9H3zM17 8v9H8M17 17l-4-4',
  photo: 'M3 4h14v12H3zM3 13l4-4 4 4 2-2 4 4M13.5 7.5h.01',
  mic: 'M10 2.5A2.5 2.5 0 0 1 12.5 5v4.5a2.5 2.5 0 0 1-5 0V5A2.5 2.5 0 0 1 10 2.5zM5 9.5a5 5 0 0 0 10 0M10 14.5v3',
  stop: 'M6 6h8v8H6z',
  markup: 'M12.5 3.5l4 4L8 16l-5 1 1-5zM10.5 5.5l4 4',
  comment: 'M3 4h14v10H9l-4 3v-3H3z',
  undo: 'M7 4L3 8l4 4M3 8h9a4.5 4.5 0 0 1 0 9H8',
  left: 'M12 4l-6 6 6 6',
  right: 'M8 4l6 6-6 6',
  down: 'M6 8l4 4 4-4',
  more: 'M4 10h.01M10 10h.01M16 10h.01',
  rename: 'M4 16l1-4 8-8 3 3-8 8zM11 6l3 3',
  remove: 'M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12',
  system: 'M3 4h14v9H3zM7 17h6M10 13v4',
  light: 'M13 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.5 1.5M14.2 14.2l1.5 1.5M4.3 15.7l1.5-1.5M14.2 5.8l1.5-1.5',
  dark: 'M16.5 12A7 7 0 0 1 8 3.5 7 7 0 1 0 16.5 12z',
}

export default function Icon({ name }) {
  return (
    <svg className={`icon icon-${name}`} viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

import { sortRatios } from '../ratio'
import Icon from './Icon'
import Popover from './Popover'
import RatioShape from './RatioShape'

const SIZE_NOTES = {
  '1K': 'Quickest',
  '2K': 'Sharper, for large screens',
  '4K': 'Most detail, for printing. Slower',
}

const sizeNote = (size, weight) => [SIZE_NOTES[size], weight !== 1 && `Counts as ${weight} images`].filter(Boolean).join('. ')

const ratioName = (value) => (value === 'auto' ? 'Auto' : value)

export function RatioPicker({ options, value, onChange }) {
  return (
    <Popover
      button={<><RatioShape value={value} />{ratioName(value)}<Icon name="down" /></>}
      buttonClass="tool" buttonLabel={`Shape: ${ratioName(value)}`} label="Shape" placement="above" className="ratio-panel"
    >
      {sortRatios(options).map((option) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>
          <RatioShape value={option} />{ratioName(option)}
        </button>
      ))}
    </Popover>
  )
}

export function SizePicker({ options, weights, value, onChange }) {
  return (
    <Popover
      button={<>{value}<Icon name="down" /></>}
      buttonClass="tool" buttonLabel={`Size: ${value}`} label="Size" placement="above" className="size-panel"
    >
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>
          <strong>{option}</strong><span>{sizeNote(option, weights[option])}</span>
        </button>
      ))}
    </Popover>
  )
}

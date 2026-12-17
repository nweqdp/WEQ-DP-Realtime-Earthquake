package main

import (
	"encoding/binary"
	"math"
	"time"
)

// stationDetectorState is a per-station, amplitude-only STA/LTA-style
// monitor. It is deliberately not an earthquake locator or EEW source.
type stationDetectorState struct {
	rate         float64
	stride       int
	short        []float64
	long         []float64
	shortSum     float64
	longSum      float64
	shortIndex   int
	longIndex    int
	shortCount   int
	longCount    int
	inputIndex   int
	processed    int
	previous     float64
	highpass     float64
	havePrev     bool
	pending      int
	pendingLevel int
	Level        int
	ActiveUntil  time.Time
}

func (d *stationDetectorState) observe(record []byte, now time.Time) int {
	samples, rate, ok := decodeMiniSeedV2Samples(record)
	if !ok || len(samples) < 8 || rate <= 0 {
		return d.expire(now)
	}
	stride := 1
	if rate > 100 {
		stride = int(math.Ceil(rate / 100))
	}
	rate /= float64(stride)
	if d.rate != rate || d.stride != stride {
		d.resetWindows(rate, stride)
	}
	alpha := math.Exp(-1 / (rate * 2)) // 2-second DC/high-pass time constant
	required := max(3, int(math.Round(rate*.25)))
	for _, sample := range samples {
		d.inputIndex++
		if (d.inputIndex-1)%d.stride != 0 || math.IsNaN(sample) || math.IsInf(sample, 0) {
			continue
		}
		if !d.havePrev {
			d.previous, d.havePrev = sample, true
			continue
		}
		d.highpass = alpha * (d.highpass + sample - d.previous)
		d.previous = sample
		amplitude := math.Abs(d.highpass)
		d.shortSum, d.shortIndex, d.shortCount = pushSTAWindow(d.short, d.shortIndex, d.shortCount, d.shortSum, amplitude)
		d.longSum, d.longIndex, d.longCount = pushSTAWindow(d.long, d.longIndex, d.longCount, d.longSum, amplitude)
		d.processed++
		if d.longCount < len(d.long) || d.shortCount < len(d.short) {
			continue
		}
		lta := d.longSum / float64(d.longCount)
		if lta < 1e-9 {
			continue
		}
		ratio := (d.shortSum / float64(d.shortCount)) / lta
		level := amplitudeLevel(ratio)
		if level == 0 {
			d.pending, d.pendingLevel = 0, 0
			continue
		}
		if level > d.pendingLevel {
			d.pendingLevel = level
		}
		d.pending++
		need := required
		if ratio >= 15 {
			need = max(2, int(math.Round(rate*.08)))
		}
		if d.pending >= need {
			if d.pendingLevel > d.Level {
				d.Level = d.pendingLevel
			}
			d.ActiveUntil = now.Add(time.Minute)
		}
	}
	return d.expire(now)
}

func (d *stationDetectorState) resetWindows(rate float64, stride int) {
	d.rate, d.stride = rate, stride
	d.short = make([]float64, max(8, int(math.Ceil(rate*.5))))
	d.long = make([]float64, max(len(d.short)+1, int(math.Ceil(rate*10))))
	d.shortSum, d.longSum = 0, 0
	d.shortIndex, d.longIndex, d.shortCount, d.longCount = 0, 0, 0, 0
	d.inputIndex, d.processed, d.pending, d.pendingLevel = 0, 0, 0, 0
	d.previous, d.highpass, d.havePrev = 0, 0, false
}

func (d *stationDetectorState) expire(now time.Time) int {
	if !now.Before(d.ActiveUntil) {
		d.Level = 0
	}
	return d.Level
}

func pushSTAWindow(window []float64, index, count int, sum, value float64) (float64, int, int) {
	if len(window) == 0 {
		return 0, 0, 0
	}
	if count == len(window) {
		sum -= window[index]
	} else {
		count++
	}
	window[index] = value
	sum += value
	index = (index + 1) % len(window)
	return sum, index, count
}

func amplitudeLevel(ratio float64) int {
	switch {
	case ratio >= 30:
		return 5
	case ratio >= 15:
		return 4
	case ratio >= 8:
		return 3
	case ratio >= 5:
		return 2
	case ratio >= 3:
		return 1
	default:
		return 0
	}
}

func decodeMiniSeedV2Samples(record []byte) ([]float64, float64, bool) {
	if !isMiniSeed2Header(record) || len(record) < 48 {
		return nil, 0, false
	}
	n := int(binary.BigEndian.Uint16(record[30:32]))
	if n < 8 || n > 1_000_000 {
		return nil, 0, false
	}
	dataOffset := int(binary.BigEndian.Uint16(record[44:46]))
	blockette := int(binary.BigEndian.Uint16(record[46:48]))
	encoding, wordOrder := -1, byte(0)
	for blockette > 0 && blockette+4 <= len(record) {
		if blockette+4 > len(record) {
			break
		}
		kind := binary.BigEndian.Uint16(record[blockette : blockette+2])
		next := int(binary.BigEndian.Uint16(record[blockette+2 : blockette+4]))
		if kind == 1000 && blockette+8 <= len(record) {
			encoding, wordOrder = int(record[blockette+4]), record[blockette+5]
			break
		}
		if next <= blockette {
			break
		}
		blockette = next
	}
	if encoding < 0 || dataOffset < 48 || dataOffset >= len(record) {
		return nil, 0, false
	}
	order := binary.ByteOrder(binary.BigEndian)
	if wordOrder == 1 {
		order = binary.LittleEndian
	}
	rate := miniSeedSampleRate(record)
	data := record[dataOffset:]
	switch encoding {
	case 1:
		if len(data) < n*2 {
			return nil, rate, false
		}
		out := make([]float64, n)
		for i := range out {
			out[i] = float64(int16(order.Uint16(data[i*2 : i*2+2])))
		}
		return out, rate, true
	case 2:
		if len(data) < n*3 {
			return nil, rate, false
		}
		out := make([]float64, n)
		for i := range out {
			o := i * 3
			var v uint32
			if wordOrder == 1 {
				v = uint32(data[o]) | uint32(data[o+1])<<8 | uint32(data[o+2])<<16
			} else {
				v = uint32(data[o])<<16 | uint32(data[o+1])<<8 | uint32(data[o+2])
			}
			out[i] = float64(signExtend(v, 24))
		}
		return out, rate, true
	case 3:
		if len(data) < n*4 {
			return nil, rate, false
		}
		out := make([]float64, n)
		for i := range out {
			out[i] = float64(int32(order.Uint32(data[i*4 : i*4+4])))
		}
		return out, rate, true
	case 4:
		if len(data) < n*4 {
			return nil, rate, false
		}
		out := make([]float64, n)
		for i := range out {
			out[i] = float64(math.Float32frombits(order.Uint32(data[i*4 : i*4+4])))
		}
		return out, rate, true
	case 5:
		if len(data) < n*8 {
			return nil, rate, false
		}
		out := make([]float64, n)
		for i := range out {
			out[i] = math.Float64frombits(order.Uint64(data[i*8 : i*8+8]))
		}
		return out, rate, true
	case 10:
		return decodeSteim(record, dataOffset, n, order, false), rate, true
	case 11:
		return decodeSteim(record, dataOffset, n, order, true), rate, true
	default:
		return nil, rate, false
	}
}

func miniSeedSampleRate(record []byte) float64 {
	factor := int(int16(binary.BigEndian.Uint16(record[32:34])))
	multiplier := int(int16(binary.BigEndian.Uint16(record[34:36])))
	rate := 0.0
	if factor > 0 {
		rate = float64(factor)
	} else if factor < 0 {
		rate = -1 / float64(factor)
	}
	if multiplier > 0 {
		rate *= float64(multiplier)
	} else if multiplier < 0 && rate > 0 {
		rate /= -float64(multiplier)
	}
	return rate
}

func decodeSteim(record []byte, dataOffset, count int, order binary.ByteOrder, steim2 bool) []float64 {
	data := record[dataOffset:]
	if len(data) < 64 {
		return nil
	}
	samples := make([]float64, 0, count)
	var previous int64
	firstDifference := true
	firstFrame := true
	for frame := 0; frame+64 <= len(data) && len(samples) < count; frame += 64 {
		control := order.Uint32(data[frame : frame+4])
		if firstFrame {
			previous = int64(int32(order.Uint32(data[4:8])))
			samples = append(samples, float64(previous))
			firstFrame = false
		}
		for wi := 1; wi < 16 && len(samples) < count; wi++ {
			if frame == 0 && (wi == 1 || wi == 2) {
				continue
			} // X0 and Xn check words
			code := (control >> (30 - 2*wi)) & 3
			if code == 0 {
				continue
			}
			word := order.Uint32(data[frame+wi*4 : frame+wi*4+4])
			diffs := unpackSteim(word, code, steim2)
			for _, diff := range diffs {
				if firstDifference {
					firstDifference = false
					continue
				}
				previous += diff
				samples = append(samples, float64(previous))
				if len(samples) >= count {
					break
				}
			}
		}
	}
	if len(samples) < count {
		return nil
	}
	return samples[:count]
}

func unpackSteim(word, code uint32, steim2 bool) []int64 {
	switch code {
	case 1:
		return []int64{signExtend(word>>24, 8), signExtend(word>>16&0xff, 8), signExtend(word>>8&0xff, 8), signExtend(word&0xff, 8)}
	case 2:
		if !steim2 {
			return []int64{signExtend(word>>16, 16), signExtend(word&0xffff, 16)}
		}
		switch word >> 30 {
		case 1:
			return []int64{signExtend(word&0x3fffffff, 30)}
		case 2:
			return []int64{signExtend(word>>15&0x7fff, 15), signExtend(word&0x7fff, 15)}
		case 3:
			return []int64{signExtend(word>>20&0x3ff, 10), signExtend(word>>10&0x3ff, 10), signExtend(word&0x3ff, 10)}
		default:
			return nil
		}
	case 3:
		if !steim2 {
			return []int64{signExtend(word, 32)}
		}
		switch word >> 30 {
		case 0:
			return []int64{signExtend(word>>24&0x3f, 6), signExtend(word>>18&0x3f, 6), signExtend(word>>12&0x3f, 6), signExtend(word>>6&0x3f, 6), signExtend(word&0x3f, 6)}
		case 1:
			return []int64{signExtend(word>>25&0x1f, 5), signExtend(word>>20&0x1f, 5), signExtend(word>>15&0x1f, 5), signExtend(word>>10&0x1f, 5), signExtend(word>>5&0x1f, 5), signExtend(word&0x1f, 5)}
		case 2:
			return []int64{signExtend(word>>24&0xf, 4), signExtend(word>>20&0xf, 4), signExtend(word>>16&0xf, 4), signExtend(word>>12&0xf, 4), signExtend(word>>8&0xf, 4), signExtend(word>>4&0xf, 4), signExtend(word&0xf, 4)}
		default:
			return nil
		}
	}
	return nil
}

func signExtend(value uint32, bits uint) int64 {
	shift := 32 - bits
	return int64(int32(value<<shift) >> shift)
}

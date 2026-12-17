// Package feed fills a price.Book: from the five public market-data sockets
// (FEED=live) or from a seeded random walk (FEED=synthetic). Read-only public
// data; no keys.
//
// The four reference venues' formats are the ones verified in
// cota-lag/recorder.js; Hyperliquid's was read from its live socket.
package feed

import (
	"encoding/json"
	"strconv"
	"time"

	"github.com/EmpowerTours/empowertours-hunt/services/chipboard/internal/price"
)

// The Hyperliquid perp this board settles on.
const hyperliquidCoin = "BTC"

// Tick is one price from one source. T is the local receive time, except for
// Hyperliquid trades, which carry Hyperliquid's own trade time.
type Tick struct {
	Src price.Source
	T   int64
	P   float64
}

// encoding/json matches keys without regard to case, and these feeds use keys
// that differ only by case (Binance sends both "e" and "E", "t" and "T"). So
// every message is opened as a map, whose keys are exact.
type obj = map[string]json.RawMessage

func asObj(raw []byte) obj {
	var m obj
	if json.Unmarshal(raw, &m) != nil {
		return nil
	}
	return m
}

func asList(raw []byte) []obj {
	var l []obj
	if json.Unmarshal(raw, &l) != nil {
		return nil
	}
	return l
}

// number reads a JSON number, or a number sent as a string; 0 if it is neither.
func number(raw json.RawMessage) float64 {
	if len(raw) == 0 {
		return 0
	}
	var s string
	if raw[0] == '"' {
		if json.Unmarshal(raw, &s) != nil {
			return 0
		}
	} else {
		s = string(raw)
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0
	}
	return f
}

func text(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return ""
	}
	return s
}

// parseHyperliquid handles the two channels subscribed to: trades, and
// activeAssetCtx, which carries the mark price.
//
// Shapes read from the live socket on 2026-12-16:
//
//	{"channel":"trades","data":[{"coin":"BTC","side":"A","px":"44062.0","sz":"0.00024","time":1797463706365,...}]}
//	{"channel":"activeAssetCtx","data":{"coin":"BTC","ctx":{"markPx":"44056.0","oraclePx":"44072.6",...}}}
func parseHyperliquid(msg []byte, r int64) []Tick {
	m := asObj(msg)
	switch text(m["channel"]) {
	case "activeAssetCtx": // the mark is an index, not a fill
		d := asObj(m["data"])
		if text(d["coin"]) != hyperliquidCoin {
			return nil
		}
		if mrk := number(asObj(d["ctx"])["markPx"]); mrk > 0 {
			return []Tick{{price.HyperliquidMark, r, mrk}}
		}
	case "trades":
		var out []Tick
		for _, t := range asList(m["data"]) {
			p := number(t["px"])
			if text(t["coin"]) != hyperliquidCoin || !(p > 0) {
				continue
			}
			// The first message after subscribing replays trades from before
			// we connected (11 s old when measured). Every trade is stamped
			// with Hyperliquid's own time so those do not look fresh. A time
			// ahead of our clock is clock skew, not a trade from the future.
			at := int64(number(t["time"]))
			if at <= 0 {
				continue
			}
			if at > r {
				at = r
			}
			out = append(out, Tick{price.Hyperliquid, at, p})
		}
		return out
	}
	return nil
}

func parseBinance(msg []byte, r int64) []Tick {
	m := asObj(msg)
	if text(m["e"]) != "trade" {
		return nil
	}
	return []Tick{{price.Binance, r, number(m["p"])}}
}

func parseOKX(msg []byte, r int64) []Tick {
	var out []Tick
	for _, t := range asList(asObj(msg)["data"]) {
		out = append(out, Tick{price.OKX, r, number(t["px"])})
	}
	return out
}

func parseBybit(msg []byte, r int64) []Tick {
	m := asObj(msg)
	if text(m["topic"]) != "publicTrade.BTCUSDT" {
		return nil
	}
	var out []Tick
	for _, t := range asList(m["data"]) {
		out = append(out, Tick{price.Bybit, r, number(t["p"])})
	}
	return out
}

func parseCoinbase(msg []byte, r int64) []Tick {
	m := asObj(msg)
	if text(m["type"]) != "match" {
		return nil
	}
	return []Tick{{price.Coinbase, r, number(m["price"])}}
}

type spec struct {
	name  string
	url   string
	sub   string   // one subscription message, or
	subs  []string // several, sent in order
	ping  string
	parse func(msg []byte, r int64) []Tick
}

const pingEvery = 20 * time.Second

var liveSpecs = []spec{
	{
		name: "hyperliquid", url: "wss://api.hyperliquid.xyz/ws",
		subs: []string{
			`{"method":"subscribe","subscription":{"type":"trades","coin":"BTC"}}`,
			`{"method":"subscribe","subscription":{"type":"activeAssetCtx","coin":"BTC"}}`,
		},
		ping: `{"method":"ping"}`, parse: parseHyperliquid,
	},
	{name: "binance", url: "wss://stream.binance.com:9443/ws/btcusdt@trade", parse: parseBinance},
	{
		name: "okx", url: "wss://ws.okx.com:8443/ws/v5/public",
		sub:  `{"op":"subscribe","args":[{"channel":"trades","instId":"BTC-USDT-SWAP"}]}`,
		ping: "ping", parse: parseOKX,
	},
	{
		name: "bybit", url: "wss://stream.bybit.com/v5/public/linear",
		sub:  `{"op":"subscribe","args":["publicTrade.BTCUSDT"]}`,
		ping: `{"op":"ping"}`, parse: parseBybit,
	},
	{
		name: "coinbase", url: "wss://ws-feed.exchange.coinbase.com",
		sub:   `{"type":"subscribe","product_ids":["BTC-USD"],"channels":["matches"]}`,
		parse: parseCoinbase,
	},
}

package engine

import "sort"

// SeasonConfig fixes a tournament season: rounds that CLOSE in [StartMs, EndMs) count.
type SeasonConfig struct {
	ID        int
	StartMs   int64
	EndMs     int64
	MinRounds int // rounds needed for the accuracy board and the season player badge
}

// WeekMs is one season week, counted from the season start.
const WeekMs = 7 * 86_400_000

// SeasonLine is one player's season totals.
type SeasonLine struct {
	Player    string  `json:"player"`
	Points    int     `json:"points"`
	Rounds    int     `json:"rounds"`
	Wins      int     `json:"wins"`     // rounds scored above the baseline (points > 0)
	Best      int     `json:"best"`     // best single-round points
	Accuracy  float64 `json:"accuracy"` // Wins / Rounds
	Qualified bool    `json:"qualified"`
	Rank      int     `json:"rank"`
	Value     float64 `json:"value"` // the number this board ranks by
}

type seasonTally struct {
	points, rounds, wins int
	best                 int
	hasBest              bool
}

// Season accumulates a season's standings. Not safe for concurrent use (the hub's lock
// guards it, like Tournament).
type Season struct {
	Cfg     SeasonConfig
	players map[string]*seasonTally
	weeks   map[int]map[string]int // week index (0-based) -> player -> points
}

func NewSeason(cfg SeasonConfig) *Season {
	return &Season{Cfg: cfg, players: map[string]*seasonTally{}, weeks: map[int]map[string]int{}}
}

// Counts reports whether a round closing at closeMs belongs to the season.
func (s *Season) Counts(closeMs int64) bool {
	return closeMs >= s.Cfg.StartMs && closeMs < s.Cfg.EndMs
}

// Ended reports whether the season is over at nowMs.
func (s *Season) Ended(nowMs int64) bool { return nowMs >= s.Cfg.EndMs }

// Weeks is the number of season weeks (a partial last week counts).
func (s *Season) Weeks() int {
	return int((s.Cfg.EndMs - s.Cfg.StartMs + WeekMs - 1) / WeekMs)
}

// Record adds one settled round's points for a player. Rounds outside the season are ignored.
func (s *Season) Record(closeMs int64, player string, points int) {
	if !s.Counts(closeMs) {
		return
	}
	t := s.players[player]
	if t == nil {
		t = &seasonTally{}
		s.players[player] = t
	}
	t.points += points
	t.rounds++
	if points > 0 {
		t.wins++
	}
	if !t.hasBest || points > t.best {
		t.best, t.hasBest = points, true
	}
	w := int((closeMs - s.Cfg.StartMs) / WeekMs)
	if s.weeks[w] == nil {
		s.weeks[w] = map[string]int{}
	}
	s.weeks[w][player] += points
}

func (s *Season) line(p string, t *seasonTally) SeasonLine {
	acc := 0.0
	if t.rounds > 0 {
		acc = float64(t.wins) / float64(t.rounds)
	}
	return SeasonLine{Player: p, Points: t.points, Rounds: t.rounds, Wins: t.wins, Best: t.best,
		Accuracy: acc, Qualified: t.rounds >= s.Cfg.MinRounds}
}

// Board kinds.
const (
	BoardScore    = "score"
	BoardAccuracy = "accuracy"
	BoardBest     = "best"
)

// Board returns a board's standings, best first, always in the same order for the same
// data. Ties: the higher value, then more rounds, then the player id. The accuracy board
// lists qualified players only (a few lucky rounds must not top it).
func (s *Season) Board(kind string) []SeasonLine {
	out := make([]SeasonLine, 0, len(s.players))
	for p, t := range s.players {
		l := s.line(p, t)
		switch kind {
		case BoardScore:
			l.Value = float64(l.Points)
		case BoardAccuracy:
			if !l.Qualified {
				continue
			}
			l.Value = l.Accuracy
		case BoardBest:
			l.Value = float64(l.Best)
		default:
			return nil
		}
		out = append(out, l)
	}
	sortLines(out)
	return out
}

// WeekBoard returns week w's (0-based) points standings.
func (s *Season) WeekBoard(w int) []SeasonLine {
	out := make([]SeasonLine, 0, len(s.weeks[w]))
	for p, pts := range s.weeks[w] {
		out = append(out, SeasonLine{Player: p, Points: pts, Value: float64(pts), Rounds: s.players[p].rounds})
	}
	sortLines(out)
	return out
}

func sortLines(out []SeasonLine) {
	sort.Slice(out, func(i, j int) bool {
		if out[i].Value != out[j].Value {
			return out[i].Value > out[j].Value
		}
		if out[i].Rounds != out[j].Rounds {
			return out[i].Rounds > out[j].Rounds
		}
		return out[i].Player < out[j].Player
	})
	for i := range out {
		out[i].Rank = i + 1
	}
}

// Award kinds, matching ChipBoardTrophy's kind numbers.
const (
	AwardScore    = 0
	AwardAccuracy = 1
	AwardBest     = 2
	AwardWeekly   = 3
	AwardPlayer   = 4
)

// Award is one line of the season's results: a trophy, and a prize when PrizeWei is set.
type Award struct {
	Player   string `json:"player"`
	Kind     int    `json:"kind"`
	Rank     int    `json:"rank"` // place on the board; the week number (1-based) for weekly; 0 for the badge
	PrizeWei string `json:"prizeWei,omitempty"`
}

// Prizes in wei (decimal strings) by board place; Weekly[i] is week i+1's top score.
// Weeks without an entry award a trophy but no prize.
type Prizes struct {
	Score    []string
	Accuracy []string
	Best     []string
	Weekly   []string
}

// TopPlaces is how many places on each board get a trophy.
const TopPlaces = 3

// Results lists every trophy and prize for the season. Call once the season has ended;
// the publisher turns it into the on-chain roots. One player may win on several boards.
func (s *Season) Results(pz Prizes) []Award {
	var out []Award
	add := func(kind int, board []SeasonLine, prizes []string) {
		for i := 0; i < len(board) && i < TopPlaces; i++ {
			a := Award{Player: board[i].Player, Kind: kind, Rank: board[i].Rank}
			if i < len(prizes) {
				a.PrizeWei = prizes[i]
			}
			out = append(out, a)
		}
	}
	add(AwardScore, s.Board(BoardScore), pz.Score)
	add(AwardAccuracy, s.Board(BoardAccuracy), pz.Accuracy)
	add(AwardBest, s.Board(BoardBest), pz.Best)
	for w := 0; w < s.Weeks(); w++ {
		wb := s.WeekBoard(w)
		if len(wb) == 0 {
			continue
		}
		a := Award{Player: wb[0].Player, Kind: AwardWeekly, Rank: w + 1}
		if w < len(pz.Weekly) {
			a.PrizeWei = pz.Weekly[w]
		}
		out = append(out, a)
	}
	players := make([]string, 0, len(s.players))
	for p, t := range s.players {
		if t.rounds >= s.Cfg.MinRounds {
			players = append(players, p)
		}
	}
	sort.Strings(players)
	for _, p := range players {
		out = append(out, Award{Player: p, Kind: AwardPlayer})
	}
	return out
}

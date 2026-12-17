package engine

import "testing"

func testSeason() *Season {
	return NewSeason(SeasonConfig{ID: 1, StartMs: 1_000_000, EndMs: 1_000_000 + 21*86_400_000, MinRounds: 3})
}

func TestSeasonCountsOnlyItsRounds(t *testing.T) {
	s := testSeason()
	s.Record(999_999, "a", 50)                 // before the start
	s.Record(1_000_000+21*86_400_000, "a", 50) // at the end: excluded
	s.Record(1_000_000, "a", 10)               // at the start: included
	if b := s.Board(BoardScore); len(b) != 1 || b[0].Points != 10 || b[0].Rounds != 1 {
		t.Fatalf("board = %+v", b)
	}
}

func TestSeasonBoardsAndTies(t *testing.T) {
	s := testSeason()
	at := int64(1_000_000)
	for _, r := range []struct {
		p   string
		pts []int
	}{
		{"alice", []int{30, -5, 10, 0}}, // 35 points, 2 wins / 4, best 30
		{"bob", []int{20, 15}},          // 35 points, 2 wins / 2 (not qualified), best 20
		{"cara", []int{5, 5, 5}},        // 15 points, 3/3, best 5
	} {
		for _, x := range r.pts {
			s.Record(at, r.p, x)
		}
	}
	score := s.Board(BoardScore)
	if score[0].Player != "alice" || score[1].Player != "bob" {
		t.Fatalf("score tie must go to more rounds: %+v", score)
	}
	acc := s.Board(BoardAccuracy)
	if len(acc) != 2 || acc[0].Player != "cara" || acc[1].Player != "alice" {
		t.Fatalf("accuracy lists qualified players only, best first: %+v", acc)
	}
	if acc[0].Accuracy != 1 || acc[1].Accuracy != 0.5 {
		t.Fatalf("accuracy values: %+v", acc)
	}
	if best := s.Board(BoardBest); best[0].Player != "alice" || best[0].Best != 30 {
		t.Fatalf("best: %+v", best)
	}
	if s.Board("nope") != nil {
		t.Fatal("unknown board must return nil")
	}
}

func TestSeasonNegativeOnlyPlayerHasNegativeBest(t *testing.T) {
	s := testSeason()
	s.Record(1_000_000, "dan", -7)
	s.Record(1_000_000, "dan", -3)
	if b := s.Board(BoardBest); b[0].Best != -3 {
		t.Fatalf("best of all-negative rounds is the least negative: %+v", b)
	}
}

func TestSeasonWeeklyAndResults(t *testing.T) {
	s := testSeason()
	w1 := int64(1_000_000)
	w2 := w1 + WeekMs + 1
	for i := 0; i < 3; i++ {
		s.Record(w1, "alice", 10)
		s.Record(w2, "bob", 20)
		s.Record(w2, "cara", 1)
	}
	if s.Weeks() != 3 {
		t.Fatalf("weeks = %d", s.Weeks())
	}
	if wb := s.WeekBoard(1); wb[0].Player != "bob" {
		t.Fatalf("week 2 board: %+v", wb)
	}
	res := s.Results(Prizes{Score: []string{"250", "150", "100"}, Weekly: []string{"40", "35"}})
	var weekly, badges, scorePrized int
	for _, a := range res {
		switch a.Kind {
		case AwardWeekly:
			weekly++
		case AwardPlayer:
			badges++
			if a.PrizeWei != "" || a.Rank != 0 {
				t.Fatalf("badge carries no prize or rank: %+v", a)
			}
		case AwardScore:
			if a.PrizeWei != "" {
				scorePrized++
			}
		}
	}
	if weekly != 2 {
		t.Fatalf("weeks with play get a weekly award, empty week 3 none: %d", weekly)
	}
	if badges != 3 || scorePrized != 3 {
		t.Fatalf("badges %d, prized score places %d", badges, scorePrized)
	}
	if res[0].Player != "bob" || res[0].PrizeWei != "250" {
		t.Fatalf("first award is the score winner with the first prize: %+v", res[0])
	}
}

func TestSeasonResultsDeterministic(t *testing.T) {
	a, b := testSeason(), testSeason()
	for i, p := range []string{"x", "y", "z", "w"} {
		for j := 0; j < 4; j++ {
			a.Record(1_000_000, p, i*j)
		}
	}
	for i, p := range []string{"w", "z", "y", "x"} {
		for j := 0; j < 4; j++ {
			b.Record(1_000_000, p, (3-i)*j)
		}
	}
	ra, rb := a.Results(Prizes{}), b.Results(Prizes{})
	if len(ra) != len(rb) {
		t.Fatal("length differs")
	}
	for i := range ra {
		if ra[i] != rb[i] {
			t.Fatalf("results depend on record order at %d: %+v vs %+v", i, ra[i], rb[i])
		}
	}
}

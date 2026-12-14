package stats

import (
	"cmp"
	"encoding/json"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/pocketbase/dbx"
)

// Summary is everything the Stats page draws above the tables. It is all
// GROUP BY results, so its size depends on days and Tsums, not rounds.
type Summary struct {
	Totals Totals     `json:"totals"`
	Daily  []DayStat  `json:"daily"`
	Tsums  []TsumStat `json:"tsums"`
	// TsumLevels is Tsums per skill level too (StatSet.TsumLevels).
	TsumLevels []TsumLevelStat `json:"tsumLevels"`
	DailyTsums []DayTsumStat   `json:"dailyTsums"`
	Mix        []MixStat       `json:"mix"`
	Chains     []ChainStat     `json:"chains"`
	Histogram  CoinHistogram   `json:"histogram"`
	// Bonus is the +Coin item's coin bonus: its rounds per multiplier.
	Bonus CoinBonus `json:"bonus"`
	// Medals are the same totals and per-Tsum figures for medals, over the
	// rounds that earned any, so the page can show them beside coins.
	Medals StatSet `json:"medals"`
	// Refiled is the rounds counted at another skill level than recorded
	// (skillfix.go), per Tsum and pair of levels; with Filter.AsRecorded, the
	// rounds the correction would move.
	Refiled []Refiled `json:"refiled"`
	// Incomplete is the rounds the rest of the filter keeps that were left out
	// for an unread figure (completeSQL); 0 when the filter keeps them.
	Incomplete int64 `json:"incompleteRounds"`
}

// StatSet is the KPI totals and the per-Tsum table for one stat.
type StatSet struct {
	Totals Totals     `json:"totals"`
	Tsums  []TsumStat `json:"tsums"`
	// TsumLevels is the same per Tsum and skill level (Filter.skill), so the
	// page can show each Tsum at its highest level with enough rounds
	// (ui/src/lib/topLevel.js) instead of every level together. Empty unless
	// the filter asks for them (Filter.TsumLevels).
	TsumLevels []TsumLevelStat `json:"tsumLevels"`
	// DailyTsums is the stat per day and Tsum: Head to head's medals an hour
	// per day. Only the medal set's is sent (the primary stat's is
	// Summary.DailyTsums); statSet leaves it nil.
	DailyTsums []DayTsumStat `json:"dailyTsums"`
}

// Totals are the KPI cards. Coin rate figures only count rounds that have both
// coins and a time, so a round with an unread time does not inflate them.
type Totals struct {
	Rounds      int64    `db:"rounds" json:"rounds"`
	AvgScore    *float64 `db:"avg_score" json:"avgScore"`
	MaxScore    *int64   `db:"max_score" json:"maxScore"`
	AvgCoins    *float64 `db:"avg_coins" json:"avgCoins"`
	MinCoins    *int64   `db:"min_coins" json:"minCoins"`
	MaxCoins    *int64   `db:"max_coins" json:"maxCoins"`
	AvgBase     *float64 `db:"avg_base" json:"avgBaseCoins"`
	AvgFinal    *float64 `db:"avg_final" json:"avgFinalCoins"`
	VarCoins    *float64 `db:"var_coins" json:"-"`
	CoinRounds  int64    `db:"coin_rounds" json:"coinRounds"`
	TotalCoins  *int64   `db:"total_coins" json:"totalCoins"`
	TotalSecs   *float64 `db:"total_secs" json:"totalSeconds"`
	AvgSecs     *float64 `db:"avg_secs" json:"avgSeconds"`
	CoinsPerSec *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	TotalMedals *int64   `db:"total_medals" json:"totalMedals"`
	// Earned is the rounds that earned medals (medals > 0): with a medal Tsum's
	// 0-medal rounds counted, how often its rounds pay out.
	Earned int64   `db:"earned" json:"earnedRounds"`
	First  *string `db:"first" json:"first"`
	Last   *string `db:"last" json:"last"`
	Spread
	Expected
	Between
}

// Robust is a Tsum's typical round's pace beside its pooled rate (expected
// coins over all the seconds), which one hours-long round can own: the
// quartiles of each round's own expected coins a second (expSQL over its
// time), each a real round's, and the share of the seconds the longest round
// holds. Nil with no expected coins, in the medal set, and always on the
// global site, whose cells keep neither.
type Robust struct {
	RateQ1     *float64 `db:"-" json:"expRateQ1"`
	RateMedian *float64 `db:"-" json:"expRateMedian"`
	RateQ3     *float64 `db:"-" json:"expRateQ3"`
	TopShare   *float64 `db:"-" json:"expTopShare"`
}

// BreakSeconds is the longest gap between one round's end and the next
// round's start on the same device that still counts as time between rounds
// (results, collecting coins, picking items, loading). A longer gap is a
// break: the script stopped, the emulator was off, the game was down. It
// judges the gap only, never a round's own length.
const BreakSeconds = 300

// deviceTagSQL is the device a round came from: its id's last 6 bytes (a
// UUIDv7 the script makes, global/CONTRACT.md §1), the same for every round of
// one device whether or not it was sent with a device name. An id of another
// shape is a device of its own, so it has no round before it.
const deviceTagSQL = "(CASE WHEN length(round_id) = 36 THEN substr(round_id, 25) ELSE round_id END)"

// gapsSQL is every round with its time between rounds as ov: the gap from
// the previous round's end on the same device to this one's start (its end
// less its time), when that is 0 to BreakSeconds; else 0. Over the whole
// table, as the round before may be any Tsum's; a filter goes on the outside,
// once the window has seen every round.
var gapsSQL = `(SELECT *, CASE WHEN g >= 0 AND g <= ` + strconv.Itoa(BreakSeconds) + ` THEN g ELSE 0 END AS ov
	FROM (SELECT *, unixepoch(played_at) - duration_seconds - LAG(unixepoch(played_at)) OVER (PARTITION BY ` + deviceTagSQL + `
		ORDER BY played_at, round_id) AS g FROM ts_rounds))`

// Between is the time between rounds (gapsSQL) of two sets of rounds. The
// rounds Expected counts: expected coins over expSeconds + BetweenSecs is an
// hour of the script running, not just of play; nil with no expected coins,
// and in the medal set. The rounds the primary stat's rate counts (rateCoins):
// coinsPerSec * RateSecs / (RateSecs + RateBetweenSecs) is the same for the
// primary stat, which is how medals get theirs; nil without such rounds.
type Between struct {
	BetweenSecs     *float64 `db:"-" json:"expBetweenSeconds"`
	RateSecs        *float64 `db:"rate_secs" json:"rateSeconds"`
	RateBetweenSecs *float64 `db:"-" json:"rateBetweenSeconds"`
}

// gapSums are one group's time between rounds: of its rounds with expected
// coins, and of its rounds the rate of column c counts.
type gapSums struct {
	G    string   `db:"grp"`
	Exp  *float64 `db:"exp"`
	Rate *float64 `db:"rate"`
}

// betweenSecs is Between's sums per group (an SQL expression), for f.col().
// The group is named grp: gapsSQL's g is the gap itself.
func betweenSecs(db dbx.Builder, f Filter, group string) (map[string]gapSums, error) {
	where, p := f.where()
	c := f.col()
	var rows []gapSums
	err := db.NewQuery(`SELECT ` + group + ` AS grp, SUM(CASE WHEN ` + expCondSQL + ` THEN ov END) AS exp,
		SUM(CASE WHEN ` + c + ` IS NOT NULL AND duration_seconds > 0 THEN ov END) AS rate FROM ` + gapsSQL + where + ` GROUP BY grp`).Bind(p).All(&rows)
	out := map[string]gapSums{}
	for _, r := range rows {
		out[r.G] = r
	}
	return out, err
}

// addSecs adds v to *sum, a nil v leaving it as it is.
func addSecs(sum **float64, v *float64) {
	if v == nil {
		return
	}
	t := *v
	if *sum != nil {
		t += **sum
	}
	*sum = &t
}

// Spread is where a set of rounds' coins fall; nil with no coin figures.
type Spread struct {
	StdCoins *float64 `db:"-" json:"stdCoins"`
	Q1       *int64   `db:"-" json:"q1Coins"`
	Median   *int64   `db:"-" json:"medianCoins"`
	Q3       *int64   `db:"-" json:"q3Coins"`
	P90      *int64   `db:"-" json:"p90Coins"`
}

type DayStat struct {
	Day         string   `db:"day" json:"day"`
	Rounds      int64    `db:"rounds" json:"rounds"`
	AvgScore    *float64 `db:"avg_score" json:"avgScore"`
	MinScore    *int64   `db:"min_score" json:"minScore"`
	MaxScore    *int64   `db:"max_score" json:"maxScore"`
	Coins       *int64   `db:"coins" json:"coins"`
	AvgCoins    *float64 `db:"avg_coins" json:"avgCoins"`
	MinCoins    *int64   `db:"min_coins" json:"minCoins"`
	MaxCoins    *int64   `db:"max_coins" json:"maxCoins"`
	CoinsPerSec *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	Expected
}

type TsumStat struct {
	Tsum        string   `db:"tsum" json:"tsum"`
	Rounds      int64    `db:"rounds" json:"rounds"`
	AvgScore    *float64 `db:"avg_score" json:"avgScore"`
	MaxScore    *int64   `db:"max_score" json:"maxScore"`
	AvgCoins    *float64 `db:"avg_coins" json:"avgCoins"`
	MinCoins    *int64   `db:"min_coins" json:"minCoins"`
	MaxCoins    *int64   `db:"max_coins" json:"maxCoins"`
	AvgBase     *float64 `db:"avg_base" json:"avgBaseCoins"`
	AvgFinal    *float64 `db:"avg_final" json:"avgFinalCoins"`
	VarCoins    *float64 `db:"var_coins" json:"-"`
	Coins       *int64   `db:"coins" json:"coins"`
	TotalSecs   *float64 `db:"total_secs" json:"totalSeconds"`
	AvgSecs     *float64 `db:"avg_secs" json:"avgSeconds"`
	CoinsPerSec *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	Earned      int64    `db:"earned" json:"earnedRounds"`
	Spread
	Expected
	Robust
	Between
}

// TsumLevelStat is one Tsum at one skill level: the level its rounds count at
// (Filter.skill), empty for the rounds without one.
type TsumLevelStat struct {
	Skill string `db:"skill" json:"skill"`
	TsumStat
}

// DayTsumStat is one Tsum on one day, for the per-day charts split by Tsum.
type DayTsumStat struct {
	Day         string   `db:"day" json:"day"`
	Tsum        string   `db:"tsum" json:"tsum"`
	Rounds      int64    `db:"rounds" json:"rounds"`
	Coins       *int64   `db:"coins" json:"coins"`
	AvgCoins    *float64 `db:"avg_coins" json:"avgCoins"`
	CoinsPerSec *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	Expected
}

// MixStat is one build × Tsum × skill level × boost-item combination. The
// page folds it into the sunburst and the items chart, and judges items within
// a skill level. Skill is the level the rounds count at (Filter.skill), ""
// when not recorded.
type MixStat struct {
	Build      string   `db:"build" json:"build"`
	Tsum       string   `db:"tsum" json:"tsum"`
	Skill      string   `db:"skill" json:"skill"`
	Items      int      `db:"items" json:"items"`
	Rounds     int64    `db:"rounds" json:"rounds"`
	Coins      *int64   `db:"coins" json:"coins"`
	CoinRounds int64    `db:"coin_rounds" json:"coinRounds"`
	RateCoin   *int64   `db:"rate_coins" json:"rateCoins"`
	RateSecs   *float64 `db:"rate_secs" json:"rateSeconds"`
	Expected
}

// ChainStat is one build × Tsum × skill level × chains-per-scan × max-chain
// pair: the two chain settings taken together, as MixStat takes the items,
// since they are tuned together. Skill, Scan and Chain are playSettingSQL's
// text, "" when not recorded.
type ChainStat struct {
	Build      string   `db:"build" json:"build"`
	Tsum       string   `db:"tsum" json:"tsum"`
	Skill      string   `db:"skill" json:"skill"`
	Scan       string   `db:"scan" json:"scan"`
	Chain      string   `db:"chain" json:"chain"`
	Rounds     int64    `db:"rounds" json:"rounds"`
	Coins      *int64   `db:"coins" json:"coins"`
	CoinRounds int64    `db:"coin_rounds" json:"coinRounds"`
	RateCoin   *int64   `db:"rate_coins" json:"rateCoins"`
	RateSecs   *float64 `db:"rate_secs" json:"rateSeconds"`
	Expected
}

// CoinHistogram counts rounds per coin bucket, split by Tsum. Rounds at
// or over Cap share the last bucket (From == Cap), so one freak round does not
// stretch the scale; Cap is nil when no round reaches it.
type CoinHistogram struct {
	Width int64     `json:"width"`
	Cap   *int64    `json:"cap"`
	Bins  []CoinBin `json:"bins"`
}

type CoinBin struct {
	From   int64  `db:"bucket" json:"from"`
	Tsum   string `db:"tsum" json:"tsum"`
	Rounds int64  `db:"rounds" json:"rounds"`
}

// CoinBonus is the +Coin rounds (bonusRoundSQL) per multiplier: per Tsum and
// per day in the filter, and over every complete round of all time (the
// filter a bare link gives), the baseline the filter's rounds are held to.
// Each list is in its key's order, then the multiplier's.
type CoinBonus struct {
	Tsums []BonusTsum `json:"tsums"`
	Daily []BonusDay  `json:"daily"`
	All   []BonusStat `json:"all"`
}

// BonusStat is one coin-bonus multiplier (BonusTimes): the rounds that drew
// it, their base coins and the coins the bonus added (final less base).
type BonusStat struct {
	Times  float64 `json:"times"`
	Rounds int64   `json:"rounds"`
	Base   int64   `json:"base"`
	Extra  int64   `json:"extra"`
}

type BonusTsum struct {
	Tsum string `json:"tsum"`
	BonusStat
}

type BonusDay struct {
	Day string `json:"day"`
	BonusStat
}

// Rate columns: coins and seconds over rounds that have both. c is the coin
// column the page asked for (Filter.coin), never user text.
func rateCoins(c string) string {
	return "SUM(CASE WHEN " + c + " IS NOT NULL AND duration_seconds > 0 THEN " + c + " END)"
}
func rateSecs(c string) string {
	return "SUM(CASE WHEN " + c + " IS NOT NULL AND duration_seconds > 0 THEN duration_seconds END)"
}
func rateExpr(c string) string { return rateCoins(c) + " * 1.0 / " + rateSecs(c) }

// coinStats are the per-group coin columns. Population variance; the square
// root is taken in Go. avg_base and avg_final are both kept for the coin bonus.
func coinStats(c string) string {
	return `AVG(` + c + `) AS avg_coins, MIN(` + c + `) AS min_coins, MAX(` + c + `) AS max_coins,
		AVG(base_coins) AS avg_base, AVG(final_coins) AS avg_final,
		AVG(` + c + ` * ` + c + ` * 1.0) - AVG(` + c + ` * 1.0) * AVG(` + c + ` * 1.0) AS var_coins, ` + rateExpr(c) + ` AS coins_per_sec`
}

// itemBits are the boost items, in the settings' names, with what each costs
// in coins. The page and the snapshot engine have the same list.
var itemBits = []struct {
	key  string
	bit  int
	cost int
}{
	{"bonusCoin", 1, 500}, {"bonus5to4", 2, 1800}, {"bonusTime", 4, 1000}, {"bonusExp", 8, 500},
	{"bonusScore", 16, 500}, {"bonusBubble", 32, 1500}, {"bonusCombo", 64, 1200},
}

// itemsKnownSQL is true when a round's settings record its items.
const itemsKnownSQL = "items IS NOT NULL"

// ExpectedBonus is what the +Coin item's coin bonus adds on average, as a
// share of base coins: 40.7 % over the global site's 515,868 +Coin rounds,
// jackpots included (August to December 2026, steady month to month); the
// commonly cited odds give 40.6 %. It was 0.39, from 29,289 rounds. A fixed figure, so expected coins carry
// none of a round's bonus luck and every engine gives the same answer. The
// engines' EXPECTED_BONUS is the same number.
const ExpectedBonus = 0.407

// Expected is the sums behind expected net coins: a round's base coins, times
// 1 + ExpectedBonus when it used +Coin, less what its items cost. Only rounds
// with base coins, a time and known items count (expCondSQL). The page divides:
// expCoins / expSeconds is the rate, expCoins / expRounds the average, and
// expSq gives the spread.
type Expected struct {
	ExpCoins  *float64 `db:"exp_coins" json:"expCoins"`
	ExpSecs   *float64 `db:"exp_secs" json:"expSeconds"`
	ExpRounds int64    `db:"exp_rounds" json:"expRounds"`
	ExpSq     *float64 `db:"exp_sq" json:"expSq"`
}

// expCondSQL keeps the rounds expected coins can be worked out for.
const expCondSQL = "base_coins IS NOT NULL AND duration_seconds > 0 AND " + itemsKnownSQL

// expSQL is a round's expected net coins, NULL outside expCondSQL.
var expSQL = "(CASE WHEN " + expCondSQL + " THEN base_coins * (CASE WHEN items & 1 THEN " +
	strconv.FormatFloat(1+ExpectedBonus, 'f', -1, 64) + " ELSE 1 END) - " + costSQL + " END)"

// expCols are Expected's columns.
var expCols = expColsOf(expSQL, expCondSQL)

// expColsOf are Expected's columns from ev, a round's expected net coins, and
// cond, true when it has them: expSQL and expCondSQL, or a column holding expSQL
// already worked out and "ev IS NOT NULL".
func expColsOf(ev, cond string) string {
	return "SUM(" + ev + ") AS exp_coins, SUM(CASE WHEN " + cond + " THEN duration_seconds END) AS exp_secs, COUNT(" +
		ev + ") AS exp_rounds, SUM(" + ev + " * " + ev + ") AS exp_sq"
}

// itemsSQL is a round's item bitmask, or -1 when its settings predate the items.
const itemsSQL = "COALESCE(items, -1)"

// costSQL is what a round's items cost, or NULL when its settings predate the items.
var costSQL = func() string {
	parts := make([]string, len(itemBits))
	for i, b := range itemBits {
		parts[i] = "(items & " + strconv.Itoa(b.bit) + " > 0) * " + strconv.Itoa(b.cost)
	}
	return "(" + strings.Join(parts, " + ") + ")"
}()

// itemsMaskSQL is the items column's value for the settings JSON in col: the
// bitmask of the items it turns on, NULL when it predates the items (has no
// bonusCoin). A true setting is one SQL takes as true, as it always was.
func itemsMaskSQL(col string) string {
	parts := make([]string, len(itemBits))
	for i, b := range itemBits {
		parts[i] = "(CASE WHEN json_extract(" + col + ", '$." + b.key + "') THEN " + strconv.Itoa(b.bit) + " ELSE 0 END)"
	}
	return "(CASE WHEN json_valid(" + col + ") AND json_type(" + col + ", '$.bonusCoin') IS NOT NULL THEN " + strings.Join(parts, " + ") + " END)"
}

// itemsOf is itemsMaskSQL for one round's settings JSON, -1 as nil.
func itemsOf(settings string) *int {
	var s map[string]any
	if json.Unmarshal([]byte(settings), &s) != nil {
		return nil
	}
	if _, ok := s["bonusCoin"]; !ok {
		return nil
	}
	mask := 0
	for _, b := range itemBits {
		if v, _ := s[b.key].(bool); v {
			mask |= b.bit
		}
	}
	return &mask
}

func stddev(v *float64) *float64 {
	if v == nil {
		return nil
	}
	s := math.Sqrt(math.Max(0, *v))
	return &s
}

// Summarize aggregates in SQL, so the page gets a few thousand numbers however
// many rounds match. tzMinutes shifts the per-day buckets to the
// viewer's clock. The queries run at once, so db must be the pool (app.DB()),
// not a transaction.
func Summarize(db dbx.Builder, f Filter, tzMinutes int) (Summary, error) {
	s := Summary{Daily: []DayStat{}, DailyTsums: []DayTsumStat{}, Mix: []MixStat{}, Chains: []ChainStat{}}
	c := f.col()
	where, p := f.where()
	p["shift"] = strconv.Itoa(tzMinutes) + " minutes"
	day := "date(played_at, {:shift})"

	var main StatSet
	var medalDays []DayTsumStat
	steps := []func() error{
		func() (err error) { main, err = statSet(db, f); return err },
		func() (err error) {
			// With medals as the primary stat the two sets are the same rounds and column.
			if f.Medals {
				return nil
			}
			s.Medals, err = statSet(db, f.medalView())
			return err
		},
		func() (err error) {
			if f.Medals {
				return nil
			}
			medalDays, err = dayTsums(db, f.medalView(), tzMinutes)
			return err
		},
		func() error {
			return db.NewQuery(`SELECT ` + day + ` AS day, COUNT(*) AS rounds, AVG(score) AS avg_score,
				MIN(score) AS min_score, MAX(score) AS max_score, SUM(` + c + `) AS coins, AVG(` + c + `) AS avg_coins,
				MIN(` + c + `) AS min_coins, MAX(` + c + `) AS max_coins, ` + rateExpr(c) + ` AS coins_per_sec, ` + expCols + `
				FROM ts_rounds` + where + ` GROUP BY day ORDER BY day`).Bind(p).All(&s.Daily)
		},
		func() (err error) { s.DailyTsums, err = dayTsums(db, f, tzMinutes); return err },
		func() (err error) { s.Mix, err = mixStats(db, f); return err },
		func() error {
			if !f.Complete {
				return nil
			}
			// The same filter less the complete rounds: the rounds it leaves out for an unread figure.
			all := f
			all.Complete = false
			w, ap := all.whereAnd("NOT (" + completeSQL + ")")
			return db.NewQuery(`SELECT COUNT(*) FROM ts_rounds` + w).Bind(ap).Row(&s.Incomplete)
		},
		func() (err error) { s.Bonus, err = coinBonus(db, f, tzMinutes); return err },
		func() (err error) { s.Refiled, err = refiledStats(db, f); return err },
		func() error {
			return db.NewQuery(`SELECT build, tsum, ` + f.skill() + ` AS skill, ` + playSettingSQL(PlaySettings[0]) + ` AS scan, ` + playSettingSQL(PlaySettings[1]) + ` AS chain,
				COUNT(*) AS rounds, SUM(` + c + `) AS coins, COUNT(` + c + `) AS coin_rounds, ` + rateCoins(c) + ` AS rate_coins, ` + rateSecs(c) + ` AS rate_secs, ` + expCols + `
				FROM ts_rounds` + where + ` GROUP BY build, tsum, skill, scan, chain ORDER BY rounds DESC, build, tsum, skill, scan, chain`).Bind(p).All(&s.Chains)
		},
	}
	if err := runAll(steps); err != nil {
		return s, err
	}
	s.Totals, s.Tsums, s.TsumLevels = main.Totals, main.Tsums, main.TsumLevels
	if f.Medals {
		s.Medals, medalDays = main, s.DailyTsums
	}
	s.Medals.DailyTsums = medalDays

	var err error
	s.Histogram, err = coinHistogram(db, f, s.Totals)
	return s, err
}

// dayTsums is f.col() per day and Tsum, its days shifted as Summarize's are.
func dayTsums(db dbx.Builder, f Filter, tzMinutes int) ([]DayTsumStat, error) {
	c := f.col()
	where, p := f.where()
	p["shift"] = strconv.Itoa(tzMinutes) + " minutes"
	out := []DayTsumStat{}
	err := db.NewQuery(`SELECT date(played_at, {:shift}) AS day, tsum, COUNT(*) AS rounds, SUM(` + c + `) AS coins,
		AVG(` + c + `) AS avg_coins, ` + rateExpr(c) + ` AS coins_per_sec, ` + expCols + ` FROM ts_rounds` + where + ` GROUP BY day, tsum ORDER BY day`).Bind(p).All(&out)
	return out, err
}

// mixStats is the summary's Mix: the primary stat per build × Tsum × item set.
func mixStats(db dbx.Builder, f Filter) ([]MixStat, error) {
	c := f.col()
	where, p := f.where()
	mix := []MixStat{}
	err := db.NewQuery(`SELECT build, tsum, ` + f.skill() + ` AS skill, ` + itemsSQL + ` AS items, COUNT(*) AS rounds, SUM(` + c + `) AS coins,
		COUNT(` + c + `) AS coin_rounds, ` + rateCoins(c) + ` AS rate_coins, ` + rateSecs(c) + ` AS rate_secs, ` + expCols + `
		FROM ts_rounds` + where + ` GROUP BY build, tsum, skill, items ORDER BY rounds DESC`).Bind(p).All(&mix)
	return mix, err
}

// coinBonus is the summary's Bonus, its days shifted as Summarize's are.
func coinBonus(db dbx.Builder, f Filter, tzMinutes int) (CoinBonus, error) {
	var tsums, days, all []bonusGroup
	err := runAll([]func() (err error){
		func() (err error) { tsums, err = bonusStats(db, f, "tsum", 0); return err },
		func() (err error) { days, err = bonusStats(db, f, "date(played_at, {:shift})", tzMinutes); return err },
		func() (err error) { all, err = bonusStats(db, ParseFilter(url.Values{}), "''", 0); return err },
	})
	cb := CoinBonus{Tsums: []BonusTsum{}, Daily: []BonusDay{}, All: []BonusStat{}}
	for _, g := range tsums {
		cb.Tsums = append(cb.Tsums, BonusTsum{g.key, g.BonusStat})
	}
	for _, g := range days {
		cb.Daily = append(cb.Daily, BonusDay{g.key, g.BonusStat})
	}
	for _, g := range all {
		cb.All = append(cb.All, g.BonusStat)
	}
	return cb, err
}

type bonusGroup struct {
	key string
	BonusStat
}

// bonusStats is f's +Coin rounds per group (an SQL expression) and
// multiplier, by group then multiplier. SQL groups them by the ratio in
// hundredths, Go snaps those to tiers.
func bonusStats(db dbx.Builder, f Filter, group string, tzMinutes int) ([]bonusGroup, error) {
	where, p := f.whereAnd(bonusRoundSQL)
	p["shift"] = strconv.Itoa(tzMinutes) + " minutes"
	var rows []struct {
		G      string `db:"g"`
		Pct    int64  `db:"pct"`
		Rounds int64  `db:"rounds"`
		Base   int64  `db:"base"`
		Final  int64  `db:"final"`
	}
	err := db.NewQuery(`SELECT ` + group + ` AS g, CAST(ROUND(final_coins * 100.0 / base_coins) AS INTEGER) AS pct, COUNT(*) AS rounds,
		SUM(base_coins) AS base, SUM(final_coins) AS final FROM ts_rounds` + where + ` GROUP BY g, pct`).Bind(p).All(&rows)
	type key struct {
		g string
		t float64
	}
	by := map[key]*bonusGroup{}
	for _, r := range rows {
		k := key{r.G, bonusTier(float64(max(r.Pct, 1)) / 100)}
		b := by[k]
		if b == nil {
			b = &bonusGroup{key: k.g, BonusStat: BonusStat{Times: k.t}}
			by[k] = b
		}
		b.Rounds += r.Rounds
		b.Base += r.Base
		b.Extra += r.Final - r.Base
	}
	out := make([]bonusGroup, 0, len(by))
	for _, b := range by {
		out = append(out, *b)
	}
	slices.SortFunc(out, func(a, b bonusGroup) int {
		return cmp.Or(strings.Compare(a.key, b.key), cmp.Compare(a.Times, b.Times))
	})
	return out, err
}

// statSet is the totals and per-Tsum figures, with their spreads, of f.col(),
// and the same per Tsum and skill level.
func statSet(db dbx.Builder, f Filter) (StatSet, error) {
	set := StatSet{Tsums: []TsumStat{}, TsumLevels: []TsumLevelStat{}}
	c := f.col()
	where, p := f.where()
	var all map[string]Spread
	var tsums, levels groupExtras
	// A level's group: its Tsum and level, which a Tsum id never holds char(31) of.
	levelKey := "tsum || char(31) || " + f.skill()
	err := runAll([]func() error{
		func() error {
			return db.NewQuery(`SELECT COUNT(*) AS rounds, AVG(score) AS avg_score, MAX(score) AS max_score, ` + coinStats(c) + `,
				COUNT(` + c + `) AS coin_rounds, SUM(` + c + `) AS total_coins, SUM(duration_seconds) AS total_secs,
				AVG(duration_seconds) AS avg_secs, SUM(medals) AS total_medals, ` + earnedSQL + `, MIN(played_at) AS first, MAX(played_at) AS last, ` + expCols + `,
				` + rateSecs(c) + ` AS rate_secs FROM ts_rounds` + where).Bind(p).One(&set.Totals)
		},
		func() error {
			return db.NewQuery(`SELECT tsum, ` + tsumCols(c) + ` FROM ts_rounds` + where + ` GROUP BY tsum ORDER BY rounds DESC`).Bind(p).All(&set.Tsums)
		},
		func() error {
			if !f.TsumLevels {
				return nil
			}
			return db.NewQuery(`SELECT tsum, ` + f.skill() + ` AS skill, ` + tsumCols(c) + ` FROM ts_rounds` + where +
				` GROUP BY tsum, skill ORDER BY rounds DESC, tsum, skill`).Bind(p).All(&set.TsumLevels)
		},
		// With the levels asked for, the time between rounds is scanned once,
		// by level, and each Tsum's is the sum of its levels'.
		func() (err error) { tsums, err = groupExtrasOf(db, f, "tsum", !f.TsumLevels); return err },
		func() (err error) {
			if f.TsumLevels {
				levels, err = groupExtrasOf(db, f, levelKey, true)
			}
			return err
		},
		func() (err error) { all, err = coinSpreads(db, f, "''"); return err },
	})
	if err != nil {
		return set, err
	}
	set.Totals.StdCoins = stddev(set.Totals.VarCoins)
	if f.TsumLevels {
		tsums.between = map[string]gapSums{}
		for k, l := range levels.between {
			id, _, _ := strings.Cut(k, "\x1f")
			t := tsums.between[id]
			t.G = id
			addSecs(&t.Exp, l.Exp)
			addSecs(&t.Rate, l.Rate)
			tsums.between[id] = t
		}
	}
	for _, g := range tsums.between {
		addSecs(&set.Totals.BetweenSecs, g.Exp)
		addSecs(&set.Totals.RateBetweenSecs, g.Rate)
	}
	for i := range set.Tsums {
		tsums.fill(&set.Tsums[i], set.Tsums[i].Tsum)
	}
	for i := range set.TsumLevels {
		l := &set.TsumLevels[i]
		levels.fill(&l.TsumStat, l.Tsum+"\x1f"+l.Skill)
	}
	if sp, ok := all[""]; ok {
		sp.StdCoins = set.Totals.StdCoins
		set.Totals.Spread = sp
	}
	return set, nil
}

// tsumCols are TsumStat's columns of column c, for a query grouped by Tsum.
func tsumCols(c string) string {
	return `COUNT(*) AS rounds, AVG(score) AS avg_score, MAX(score) AS max_score, ` + coinStats(c) + `,
		SUM(` + c + `) AS coins, SUM(duration_seconds) AS total_secs, AVG(duration_seconds) AS avg_secs, ` + earnedSQL + `, ` + expCols + `,
		` + rateSecs(c) + ` AS rate_secs`
}

// groupExtras are the figures of a per-group TsumStat its own query cannot
// give: the time between rounds, the typical round's pace and the spreads.
type groupExtras struct {
	between map[string]gapSums
	robust  map[string]Robust
	spreads map[string]Spread
	// extras: the typical round's pace and the time between rounds of expected
	// coins, which the medal set leaves nil. Its rate's time between rounds it has.
	extras bool
}

// groupExtrasOf is groupExtras per group, an SQL expression.
// The time between rounds it scans only when between is set.
func groupExtrasOf(db dbx.Builder, f Filter, group string, between bool) (groupExtras, error) {
	g := groupExtras{extras: !f.onlyMedals}
	err := runAll([]func() error{
		func() (err error) {
			if between {
				g.between, err = betweenSecs(db, f, group)
			}
			return err
		},
		func() (err error) {
			if g.extras {
				g.robust, err = robustRates(db, f, group)
			}
			return err
		},
		func() (err error) { g.spreads, err = coinSpreads(db, f, group); return err },
	})
	if !g.extras {
		for k, b := range g.between {
			b.Exp = nil
			g.between[k] = b
		}
	}
	return g, err
}

// fill completes t, the row of group key, from g.
func (g groupExtras) fill(t *TsumStat, key string) {
	b := g.between[key]
	t.BetweenSecs, t.RateBetweenSecs = b.Exp, b.Rate
	t.Robust = g.robust[key]
	t.StdCoins = stddev(t.VarCoins)
	if sp, ok := g.spreads[key]; ok {
		sp.StdCoins = t.StdCoins
		t.Spread = sp
	}
}

// earnedSQL counts the rounds that earned medals.
const earnedSQL = "COUNT(CASE WHEN medals > 0 THEN 1 END) AS earned"

// runAll runs the steps at once and returns the first error. Each step fills
// its own field; on 50k rounds this takes the summary from about 0.7 s one
// after another to the slowest step's 0.2 s.
func runAll(steps []func() error) error {
	errs := make([]error, len(steps))
	var wg sync.WaitGroup
	for i, step := range steps {
		wg.Add(1)
		go func() { defer wg.Done(); errs[i] = step() }()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

// coinSpreads returns the quartiles and 90th percentile of f.col() per group.
// Each is the lower nearest-rank value, so it is always a real round.
func coinSpreads(db dbx.Builder, f Filter, group string) (map[string]Spread, error) {
	c := f.col()
	where, p := f.whereAnd(c + " IS NOT NULL")
	var rows []struct {
		G   string `db:"g"`
		Q1  *int64 `db:"q1"`
		Med *int64 `db:"med"`
		Q3  *int64 `db:"q3"`
		P90 *int64 `db:"p90"`
	}
	at := func(frac string) string { return "MAX(CASE WHEN rn = 1 + (n - 1) * " + frac + " THEN v END)" }
	err := db.NewQuery(`SELECT g, ` + at("1 / 4") + ` AS q1, ` + at("1 / 2") + ` AS med, ` + at("3 / 4") + ` AS q3, ` + at("9 / 10") + ` AS p90
		FROM (SELECT ` + group + ` AS g, ` + c + ` AS v,
			ROW_NUMBER() OVER (PARTITION BY ` + group + ` ORDER BY ` + c + `) AS rn,
			COUNT(*) OVER (PARTITION BY ` + group + `) AS n
			FROM ts_rounds` + where + `) GROUP BY g`).Bind(p).All(&rows)
	out := map[string]Spread{}
	for _, r := range rows {
		out[r.G] = Spread{Q1: r.Q1, Median: r.Med, Q3: r.Q3, P90: r.P90}
	}
	return out, err
}

// robustRates is Robust per group: each round's expected coins a second, its
// quartiles the lower nearest-rank values (as coinSpreads), and the longest
// round's share of the group's seconds.
func robustRates(db dbx.Builder, f Filter, group string) (map[string]Robust, error) {
	where, p := f.whereAnd(expCondSQL)
	var rows []struct {
		G   string   `db:"g"`
		Q1  *float64 `db:"q1"`
		Med *float64 `db:"med"`
		Q3  *float64 `db:"q3"`
		Top *float64 `db:"top"`
	}
	at := func(frac string) string { return "MAX(CASE WHEN rn = 1 + (n - 1) * " + frac + " THEN v END)" }
	err := db.NewQuery(`SELECT g, ` + at("1 / 4") + ` AS q1, ` + at("1 / 2") + ` AS med, ` + at("3 / 4") + ` AS q3,
		MAX(duration_seconds) / SUM(duration_seconds) AS top
		FROM (SELECT ` + group + ` AS g, v, duration_seconds,
			ROW_NUMBER() OVER (PARTITION BY ` + group + ` ORDER BY v) AS rn, COUNT(*) OVER (PARTITION BY ` + group + `) AS n
			FROM (SELECT *, ` + expSQL + ` / duration_seconds AS v FROM ts_rounds` + where + `)) GROUP BY g`).Bind(p).All(&rows)
	out := map[string]Robust{}
	for _, r := range rows {
		out[r.G] = Robust{RateQ1: r.Q1, RateMedian: r.Med, RateQ3: r.Q3, TopShare: r.Top}
	}
	return out, err
}

// coinHistogram buckets the chosen coins into about 24 bins of a round width,
// from the lowest round up to Q3 + 1.5 × the middle half's width (Tukey's fence).
func coinHistogram(db dbx.Builder, f Filter, t Totals) (CoinHistogram, error) {
	h := CoinHistogram{Bins: []CoinBin{}}
	width, limit, ok := histBounds(t)
	if !ok {
		return h, nil
	}
	h.Width = width
	if *t.MaxCoins >= limit {
		h.Cap = &limit
	}
	c := f.col()
	where, p := f.whereAnd(c + " IS NOT NULL")
	p["w"] = h.Width
	p["cap"] = limit
	err := db.NewQuery(`SELECT ` + bucketSQL + ` AS bucket, tsum, COUNT(*) AS rounds
		FROM (SELECT ` + c + ` AS v, tsum FROM ts_rounds` + where + `) GROUP BY bucket, tsum ORDER BY bucket`).Bind(p).All(&h.Bins)
	return h, err
}

// bucketSQL is v's histogram bucket for width {:w}, with everything from {:cap}
// up in the last: v minus its floored remainder, so net coins below zero bucket
// downwards too.
const bucketSQL = "MIN(v - ((v % {:w}) + {:w}) % {:w}, {:cap})"

// histBounds is the histogram's bucket width and the start of its last
// bucket for rounds with totals t; ok is false when they have no coin figures.
func histBounds(t Totals) (width, limit int64, ok bool) {
	if t.MinCoins == nil || t.MaxCoins == nil {
		return 0, 0, false
	}
	lo, hi := *t.MinCoins, *t.MaxCoins
	if t.Q1 != nil && t.Q3 != nil {
		hi = min(hi, *t.Q3+3*(*t.Q3-*t.Q1)/2)
	}
	width = niceStep(float64(hi-lo) / 24)
	return width, (floorDiv(hi, width) + 1) * width, true
}

// floorDiv is a / b rounded down, for b > 0.
func floorDiv(a, b int64) int64 {
	q := a / b
	if a%b < 0 {
		q--
	}
	return q
}

// niceStep rounds up to 1, 2 or 5 times a power of ten, and at least 1.
func niceStep(raw float64) int64 {
	if raw <= 1 {
		return 1
	}
	mag := math.Pow(10, math.Floor(math.Log10(raw)))
	for _, m := range []float64{1, 2, 5, 10} {
		if raw <= m*mag {
			return int64(m * mag)
		}
	}
	return int64(10 * mag)
}

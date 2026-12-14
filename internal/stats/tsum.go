package stats

import (
	"github.com/pocketbase/dbx"
)

// TsumDetail is the Tsum page: one Tsum's summary, its figures split by what
// changes from round to round (each script setting, the skill type, the
// script version, the device), its recent form, and every Tsum's rate in the
// same filter, for its rank.
type TsumDetail struct {
	Summary  Summary       `json:"summary"`
	Settings []SettingStat `json:"settings"`
	// Chains are by chains per scan and max chain length together, most played first.
	Chains []ChainGroup `json:"chains"`
	// Combos are by every setting a player picks for the Tsum at once (ComboStat),
	// most played first, then by key: which whole setup earns the most.
	Combos []ComboStat `json:"combos"`
	// SkillTypes are by the script's skill type, "" for the rounds sent without one.
	SkillTypes []GroupStat `json:"skillTypes"`
	Versions   []GroupStat `json:"versions"`
	Devices    []GroupStat `json:"devices"`
	Field      []FieldStat `json:"field"`
	// Form is the newest FormRounds rounds (key "recent") and the FormRounds
	// before them ("before").
	Form []GroupStat `json:"form"`
	// SkillBins are the summary's histogram buckets split by skill level.
	SkillBins []SkillBin `json:"skillBins"`
	Earn      Earn       `json:"earn"`
	// Target counts the rounds under the page's target; nil without one.
	Target *TargetStat `json:"target"`
	// Jackpots are the coin-bonus jackpots (JackpotTimes) the figures leave
	// out, in final coins; nil in base coins and medals, which they do not
	// touch. The summary's highest coins and its items (mix) still count
	// them, since they are what the +Coin item pays, and so does Earn.
	Jackpots *JackpotStat `json:"jackpots"`
}

// JackpotStat is the jackpot rounds left out: how many, and their coins.
type JackpotStat struct {
	Rounds int64  `db:"rounds" json:"rounds"`
	Coins  *int64 `db:"coins" json:"coins"`
}

// FormRounds is how many rounds make up recent form.
const FormRounds = 50

// SkillBin is one histogram bucket's rounds at one skill level.
type SkillBin struct {
	Skill  string `db:"k" json:"skill"`
	From   int64  `db:"bucket" json:"from"`
	Rounds int64  `db:"rounds" json:"rounds"`
}

// Earn is what every Tsum in the filter earns a second of play, for how long
// boxes take: final coins (less item costs when net), and medals, with a
// round that has none counting as 0.
type Earn struct {
	CoinsPerSec  *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	MedalsPerSec *float64 `db:"medals_per_sec" json:"medalsPerSec"`
}

// TargetStat is how many of the rounds with the primary stat fell under the target.
type TargetStat struct {
	Target int64 `db:"-" json:"target"`
	Rounds int64 `db:"rounds" json:"rounds"`
	Under  int64 `db:"under" json:"under"`
}

// GroupStat is the primary stat over the rounds that share one key.
type GroupStat struct {
	Key         string   `db:"k" json:"key"`
	Rounds      int64    `db:"rounds" json:"rounds"`
	AvgCoins    *float64 `db:"avg_coins" json:"avgCoins"`
	MaxCoins    *int64   `db:"max_coins" json:"maxCoins"`
	CoinsPerSec *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	AvgScore    *float64 `db:"avg_score" json:"avgScore"`
	First       string   `db:"first" json:"first"`
	Last        string   `db:"last" json:"last"`
	Expected
}

// SettingStat is a GroupStat for one value (Key) of one script setting.
type SettingStat struct {
	Setting string `db:"setting" json:"setting"`
	GroupStat
}

// ChainGroup is a GroupStat for one chains-per-scan × max-chain pair (Key is
// "scan,chain"); Scan and Chain are playSettingSQL's text, "" when not recorded.
type ChainGroup struct {
	Scan  string `db:"scan" json:"scan"`
	Chain string `db:"chain" json:"chain"`
	GroupStat
}

// ComboStat is a GroupStat for one combination of the settings a player picks
// for a Tsum: the skill level (skillLevelSQL's text), the item set (itemsSQL,
// -1 unknown), chains per scan, max chain length and the bubble strategy
// (playSettingSQL's text) and the skill type, each "" where not recorded. Key
// is the six joined by commas, in that order. The global site's cells are
// keyed by all six, so it answers the same (global/CONTRACT.md §6.3).
type ComboStat struct {
	Skill     string `db:"skill" json:"skill"`
	Items     int64  `db:"items" json:"items"`
	Scan      string `db:"scan" json:"scan"`
	Chain     string `db:"chain" json:"chain"`
	Bubble    string `db:"bubble" json:"bubble"`
	SkillType string `db:"skill_type" json:"skillType"`
	GroupStat
}

// FieldStat is one Tsum's rate, with the sums behind it so the page can add
// Tsums up.
type FieldStat struct {
	Tsum        string   `db:"tsum" json:"tsum"`
	Rounds      int64    `db:"rounds" json:"rounds"`
	RateCoins   *int64   `db:"rate_coins" json:"rateCoins"`
	RateSecs    *float64 `db:"rate_secs" json:"rateSeconds"`
	CoinsPerSec *float64 `db:"coins_per_sec" json:"coinsPerSec"`
	Expected
}

// settingsSQL is a round's settings when they are a JSON object, else an empty
// one, so json_each never sees bad JSON.
const settingsSQL = "(CASE WHEN json_valid(settings) AND json_type(settings) = 'object' THEN settings ELSE '{}' END)"

// settingValueSQL is a setting's value as text: true, false, null, the number
// (a whole real without its ".0") or the string. The engine's settingText matches it.
const settingValueSQL = `(CASE j.type WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN 'null'
	WHEN 'real' THEN (CASE WHEN j.value = CAST(j.value AS INTEGER) THEN CAST(CAST(j.value AS INTEGER) AS TEXT) ELSE CAST(j.value AS TEXT) END)
	ELSE CAST(j.value AS TEXT) END)`

// settingValue is settingValueSQL with a re-filed round's skillLevel as the
// level it counts at (skillfix.go), unless f counts levels as recorded.
func (f Filter) settingValue() string {
	if f.AsRecorded {
		return settingValueSQL
	}
	return "(CASE WHEN j.key = 'skillLevel' AND skill_eff <> skill_level THEN skill_eff ELSE " + settingValueSQL + " END)"
}

// groupStats are GroupStat's columns for the primary stat c.
func groupStats(c string) string { return groupStatsWith(c, expCols) }

// groupStatsWith are groupStats with exp as the Expected columns (expColsOf).
func groupStatsWith(c, exp string) string {
	return `COUNT(*) AS rounds, AVG(` + c + `) AS avg_coins, MAX(` + c + `) AS max_coins, ` + rateExpr(c) + ` AS coins_per_sec,
		AVG(score) AS avg_score, MIN(played_at) AS first, MAX(played_at) AS last, ` + exp
}

// skillSQL joins a round to its skillLevel setting as k (settingValueSQL).
const skillSQL = "json_each(" + settingsSQL + ") AS j"
const skillWhere = "j.key = 'skillLevel' AND j.type NOT IN ('object', 'array')"

// DescribeTsum is the Tsum page for tsum, within the rest of f (f.Tsums is
// ignored). target, when set, counts the rounds under it. In final coins it
// leaves out the coin-bonus jackpots (TsumDetail.Jackpots), the rank's other
// Tsums' too: luck that has nothing to do with the Tsum, which one round in
// a few hundred would otherwise swing.
func DescribeTsum(db dbx.Builder, f Filter, tsum string, tzMinutes int, target *int64) (TsumDetail, error) {
	// One Tsum's page never shows its summary per skill level.
	f.TsumLevels = false
	d := TsumDetail{Settings: []SettingStat{}, Chains: []ChainGroup{}, Combos: []ComboStat{}, SkillTypes: []GroupStat{}, Versions: []GroupStat{}, Devices: []GroupStat{}, Field: []FieldStat{},
		Form: []GroupStat{}, SkillBins: []SkillBin{}}
	all := f
	all.Tsums = nil
	// What boxes are paid with, whatever the primary stat.
	earn := all
	earn.Medals, earn.FinalCoins = false, true
	f.Tsums = []string{tsum}
	// Every round of the Tsum, jackpots and all: the highest and the items.
	whole := f
	jackpots := f.FinalCoins && !f.Medals
	f.noJackpots, all.noJackpots = jackpots, jackpots
	c := f.col()
	where, p := f.where()
	err := runAll([]func() error{
		func() (err error) { d.Summary, err = Summarize(db, f, tzMinutes); return err },
		func() error {
			// Each round's expected coins once, before json_each makes a row per setting of it.
			return db.NewQuery(`WITH r AS MATERIALIZED (SELECT *, ` + expSQL + ` AS ev FROM ts_rounds` + where + `)
				SELECT j.key AS setting, ` + f.settingValue() + ` AS k, ` + groupStatsWith(c, expColsOf("ev", "ev IS NOT NULL")) + `
				FROM r, json_each(` + settingsSQL + `) AS j WHERE j.type NOT IN ('object', 'array')
				GROUP BY setting, k ORDER BY setting, k`).Bind(p).All(&d.Settings)
		},
		func() error {
			return db.NewQuery(`SELECT scan, chain, scan || ',' || chain AS k, ` + groupStats(c) + `
				FROM (SELECT *, ` + playSettingSQL(PlaySettings[0]) + ` AS scan, ` + playSettingSQL(PlaySettings[1]) + ` AS chain FROM ts_rounds` + where + `)
				GROUP BY scan, chain ORDER BY rounds DESC, scan, chain`).Bind(p).All(&d.Chains)
		},
		func() error {
			// The inner names (it, st) differ from the columns, so items and skill_type stay the rounds' own inside the sums.
			return db.NewQuery(`SELECT skill, it AS items, scan, chain, bubble, st AS skill_type,
				skill || ',' || it || ',' || scan || ',' || chain || ',' || bubble || ',' || st AS k, ` + groupStats(c) + `
				FROM (SELECT *, ` + f.skill() + ` AS skill, ` + itemsSQL + ` AS it, skill_type AS st, ` + playSettingSQL(PlaySettings[0]) + ` AS scan, ` +
				playSettingSQL(PlaySettings[1]) + ` AS chain, ` + playSettingSQL(PlaySettings[2]) + ` AS bubble FROM ts_rounds` + where + `)
				GROUP BY skill, it, scan, chain, bubble, st ORDER BY rounds DESC, k`).Bind(p).All(&d.Combos)
		},
		func() error {
			return db.NewQuery(`SELECT skill_type AS k, ` + groupStats(c) + ` FROM ts_rounds` + where +
				` GROUP BY k ORDER BY rounds DESC, k`).Bind(p).All(&d.SkillTypes)
		},
		func() error {
			return db.NewQuery(`SELECT script_version AS k, ` + groupStats(c) + ` FROM ts_rounds` + where +
				` GROUP BY k ORDER BY last DESC, k`).Bind(p).All(&d.Versions)
		},
		func() error {
			return db.NewQuery(`SELECT device AS k, ` + groupStats(c) + ` FROM ts_rounds` + where +
				` GROUP BY k ORDER BY rounds DESC, k`).Bind(p).All(&d.Devices)
		},
		func() error {
			q := withParam(p, "n", FormRounds)
			// round_id breaks ties, as the rounds table does.
			return db.NewQuery(`SELECT CASE WHEN rn <= {:n} THEN 'recent' ELSE 'before' END AS k, ` + groupStats(c) + `
				FROM (SELECT *, ROW_NUMBER() OVER (ORDER BY played_at DESC, round_id DESC) AS rn FROM ts_rounds` + where + `)
				WHERE rn <= 2 * {:n} GROUP BY k ORDER BY k DESC`).Bind(q).All(&d.Form)
		},
		func() error {
			w, ep := earn.where()
			return db.NewQuery(`SELECT ` + rateExpr(earn.coins()) + ` AS coins_per_sec, ` + rateExpr("COALESCE(medals, 0)") + ` AS medals_per_sec
				FROM ts_rounds` + w).Bind(ep).One(&d.Earn)
		},
		func() error {
			if target == nil {
				return nil
			}
			q := withParam(p, "target", *target)
			d.Target = &TargetStat{Target: *target}
			return db.NewQuery(`SELECT COUNT(` + c + `) AS rounds, COUNT(CASE WHEN ` + c + ` < {:target} THEN 1 END) AS under
				FROM ts_rounds` + where).Bind(q).One(d.Target)
		},
		func() error {
			if !jackpots {
				return nil
			}
			w, jp := whole.whereAnd(jackpotSQL)
			d.Jackpots = &JackpotStat{}
			return db.NewQuery(`SELECT COUNT(*) AS rounds, SUM(` + c + `) AS coins FROM ts_rounds` + w).Bind(jp).One(d.Jackpots)
		},
		func() error {
			w, ap := all.where()
			return db.NewQuery(`SELECT tsum, COUNT(*) AS rounds, ` + rateCoins(c) + ` AS rate_coins, ` + rateSecs(c) + ` AS rate_secs, ` +
				rateExpr(c) + ` AS coins_per_sec, ` + expCols + ` FROM ts_rounds` + w + ` GROUP BY tsum ORDER BY tsum`).Bind(ap).All(&d.Field)
		},
	})
	if err != nil {
		return d, err
	}
	// The skill levels' buckets match the summary's histogram, so it runs after.
	if width, limit, ok := histBounds(d.Summary.Totals); ok {
		sw, sp := f.whereAnd(skillWhere, c+" IS NOT NULL")
		sp["w"], sp["cap"] = width, limit
		err = db.NewQuery(`SELECT k, ` + bucketSQL + ` AS bucket, COUNT(*) AS rounds
			FROM (SELECT ` + f.settingValue() + ` AS k, ` + c + ` AS v FROM ts_rounds, ` + skillSQL + sw + `)
			GROUP BY k, bucket ORDER BY k, bucket`).Bind(sp).All(&d.SkillBins)
	}
	if err != nil || d.Jackpots == nil || d.Jackpots.Rounds == 0 {
		return d, err
	}
	// Last, as the histogram's bounds above are those of the rounds kept.
	return d, withJackpots(db, &d.Summary, whole)
}

// withJackpots puts the jackpots left out of s back where they still count:
// the highest coins, and the items (what the +Coin item pays). whole is the
// filter with them.
func withJackpots(db dbx.Builder, s *Summary, whole Filter) error {
	var hi struct {
		Max *int64 `db:"max_coins"`
	}
	w, p := whole.where()
	if err := db.NewQuery(`SELECT MAX(` + whole.col() + `) AS max_coins FROM ts_rounds` + w).Bind(p).One(&hi); err != nil {
		return err
	}
	s.Totals.MaxCoins = hi.Max
	for i := range s.Tsums {
		s.Tsums[i].MaxCoins = hi.Max
	}
	var err error
	s.Mix, err = mixStats(db, whole)
	return err
}

// withParam is a copy of p with k set, since the queries share p while they run.
func withParam(p dbx.Params, k string, v any) dbx.Params {
	q := dbx.Params{k: v}
	for pk, pv := range p {
		q[pk] = pv
	}
	return q
}

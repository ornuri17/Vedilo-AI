Each question was asked 5 more times with `judge:record --repeat 5`. A check is one question in one of those runs; it is the same when its verdict is the cassette's.

| Rule | Requests | Questions | Same verdict as the cassette | Questions with every run the same |
| --- | --- | --- | --- | --- |
| `rule.forms.error-suggestion` | 12 | 29 | 136/145 93.8% | 26/29 |
| `rule.labels.descriptive` | 16 | 111 | 555/555 100.0% | 111/111 |
| All | 28 | 140 | 691/700 98.7% | 137/140 |

Changed verdicts (cassette verdict, then each run's):

- `rule.forms.error-suggestion` 7600e72ec660 field-3: meets -> meets, cannot_tell, cannot_tell, meets, meets
- `rule.forms.error-suggestion` 2d6d32f2d8c4 field-1: cannot_tell -> meets, cannot_tell, meets, meets, meets
- `rule.forms.error-suggestion` 613f5e120624 field-3: cannot_tell -> meets, meets, cannot_tell, cannot_tell, meets

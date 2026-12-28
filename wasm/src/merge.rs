//! Score consecutive rules with distinct selectors and small, plain bodies.
//! A row holds the declaration count and selector length, then (property id, pair id, size) triples.
//! JS still checks the winning merge for shorthand resets and cascade conflicts.

const MAX_DECLARATIONS: usize = 8;

// A single bounded scratch area for the synchronous JS caller. Delimiter
// searches may allocate separately without disturbing a packed run.
const CAPACITY: usize = 65536;
static mut ROWS: [u32; CAPACITY] = [0; CAPACITY];

#[no_mangle]
pub extern "C" fn row_buffer() -> *mut u32 {
    std::ptr::addr_of_mut!(ROWS).cast()
}

#[no_mangle]
pub extern "C" fn row_capacity() -> usize {
    CAPACITY
}

struct Rule<'a> {
    selector: i64,
    declarations: &'a [u32],
}

impl<'a> Rule<'a> {
    fn read(input: &mut &'a [u32]) -> Option<Self> {
        let (&count, rest) = input.split_first()?;
        let (&selector, rest) = rest.split_first()?;
        if count == 0 || count as usize > MAX_DECLARATIONS {
            return None;
        }
        let (declarations, next) = rest.split_at_checked(3 * count as usize)?;
        *input = next;
        Some(Self {
            selector: selector.into(),
            declarations,
        })
    }

    fn count(&self) -> usize {
        self.declarations.len() / 3
    }

    /// Removing a declaration saves its size. If any declarations remain on
    /// this rule, the shared selector list costs a second copy of its selector.
    fn savings(&self, removed: i64, count: usize) -> i64 {
        if count == self.count() {
            removed
        } else {
            removed - self.selector
        }
    }

    fn shared_savings(&self, first: &Self, common: u32) -> i64 {
        let mut removed = 0;
        for current in self.declarations.chunks_exact(3) {
            for (index, original) in first.declarations.chunks_exact(3).enumerate() {
                if common & (1 << index) != 0 && current[1] == original[1] {
                    removed += i64::from(current[2]);
                    break;
                }
            }
        }
        self.savings(removed, common.count_ones() as usize)
    }
}

/// Returns (length examined, most profitable prefix length). A zero winner
/// proves that even ignoring conflicts there is no shorter combination.
fn measure(mut input: &[u32]) -> Option<(u32, u32)> {
    let first = Rule::read(&mut input)?;
    let tail = input;
    let mut length = 1;
    let mut best = 0;
    let mut best_savings = 0;
    let mut savings = 0;
    let mut common: u32 = (1 << first.count()) - 1;
    let mut restates_first = true;
    while !input.is_empty() {
        let rule = Rule::read(&mut input)?;
        let mut matches = 0u32;
        let mut properties = 0;
        let mut removed = 0;
        for current in rule.declarations.chunks_exact(3) {
            for (index, original) in first.declarations.chunks_exact(3).enumerate() {
                if current[0] == original[0] {
                    properties += 1;
                    if current[1] == original[1] {
                        matches |= 1 << index;
                        removed += i64::from(current[2]);
                    }
                    break;
                }
            }
        }
        let previous = common;
        common &= matches;
        if common == 0 {
            break;
        }
        let was_restating = restates_first;
        restates_first &= properties == first.count();
        // Each additional selector costs one comma. When all rules contain
        // every property of the first, they can keep different overrides.
        if restates_first {
            savings += rule.savings(removed, matches.count_ones() as usize) - 1;
        } else if was_restating || common != previous {
            // Only the intersection moves. Each bit can drop out just once.
            savings = first.savings(0, common.count_ones() as usize);
            let mut rows = tail;
            for _ in 0..length {
                savings += Rule::read(&mut rows)?.shared_savings(&first, common) - 1;
            }
        } else {
            savings += rule.shared_savings(&first, common) - 1;
        }
        length += 1;
        if savings > 0 && savings >= best_savings {
            best = length;
            best_savings = savings;
        }
    }
    Some((length, best))
}

/// # Safety
/// `ptr` points to `words` initialized u32s in the shared Wasm workspace.
#[no_mangle]
pub unsafe extern "C" fn measure_run(ptr: *const u32, words: usize) -> u32 {
    let input = unsafe { std::slice::from_raw_parts(ptr, words) };
    match measure(input) {
        Some((length, best)) if length <= u16::MAX as u32 => (best << 16) | length,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::measure;

    #[test]
    fn distinct_bodies_cost_an_extra_selector() {
        let rows = [2, 16, 1, 1, 8, 2, 2, 4, 2, 16, 1, 1, 8, 2, 3, 4];
        assert_eq!(measure(&rows), Some((2, 0)));
    }

    #[test]
    fn picks_longer_ties_and_stops_at_empty_intersection() {
        let rows = [
            1, 3, 1, 1, 5, 1, 3, 1, 1, 5, 2, 4, 1, 1, 5, 2, 2, 7, 1, 3, 2, 2, 7,
        ];
        assert_eq!(measure(&rows), Some((3, 3)));
    }

    #[test]
    fn rescores_when_the_shared_set_shrinks() {
        let rows = [
            2, 2, 1, 1, 4, 2, 2, 20, 2, 2, 1, 1, 4, 2, 2, 20, 1, 2, 1, 1, 4,
        ];
        assert_eq!(measure(&rows), Some((3, 2)));
        assert_eq!(measure(&rows[..3]), None);
    }
}

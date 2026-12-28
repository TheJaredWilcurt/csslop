//! CSS delimiter scanning and merge scoring.

mod merge;

/// # Safety
/// Both pointer/length pairs must designate initialized bytes in Wasm memory.
#[no_mangle]
pub unsafe extern "C" fn find_delimiter(
    ptr: *const u8,
    len: usize,
    delimiters: *const u8,
    delimiter_len: usize,
) -> i32 {
    let input = unsafe { std::slice::from_raw_parts(ptr, len) };
    let delimiters = unsafe { std::slice::from_raw_parts(delimiters, delimiter_len) };
    let mut i = 0;
    while i < len {
        match input[i] {
            b'/' if i + 1 < len && input[i + 1] == b'*' => {
                i += 2;
                while i + 1 < len && !(input[i] == b'*' && input[i + 1] == b'/') {
                    i += 1;
                }
                i = if i + 1 < len { i + 2 } else { len };
            }
            b'\\' => i += 2,
            b'\'' | b'"' => i = skip_quote(input, i),
            b'(' => i = skip_group(input, i, b')'),
            b'[' => i = skip_group(input, i, b']'),
            c if delimiters.contains(&c) => return i as i32,
            _ => i += 1,
        }
    }
    -1
}

fn skip_quote(input: &[u8], start: usize) -> usize {
    let quote = input[start];
    let mut i = start + 1;
    while i < input.len() {
        if input[i] == b'\\' {
            i += 2;
        } else if input[i] == quote {
            return i + 1;
        } else {
            i += 1;
        }
    }
    i
}

fn skip_group(input: &[u8], start: usize, close: u8) -> usize {
    let open = input[start];
    let mut depth = 1usize;
    let mut i = start + 1;
    while i < input.len() {
        match input[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'\'' | b'"' => {
                i = skip_quote(input, i);
                continue;
            }
            c if c == open => depth += 1,
            c if c == close => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    input.len()
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// # Safety
/// The pointer and length must come from one outstanding call to `alloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len));
}

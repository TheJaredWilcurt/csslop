<p align="center"><img width="700" alt="CSSLOP logo (hand drawn)" src="https://github.com/user-attachments/assets/f931fa77-1e1f-470f-bb28-1b2a7fb2609d" /></p>


# CSSLOP


## NOT FOR PRODUCTION USE


### Experimental, vibe-coded, CSS minification library


**The experiment:**

* Use the tests from the open source, 3rd-party, CSS minification auditing library [css-minify-tests](https://github.com/keithamus/css-minify-tests).
* Have AI completely generate the library logic to pass all tests.
* Have me (an experienced library author) validate the outcomes and [make upstream corrections and improvements](https://github.com/keithamus/css-minify-tests/issues?q=author%3ATheJaredWilcurt) to the tests library.

**The Results:**

* All tests pass.
* Several new tests were created upstream, and some existing tests were improved/fixed upstream (all manually by me, no AI used).
* The `src` folder is 100% vibe coded, and despite passing all tests, is absolutely not worth using as CSSLOP often outputs invalid CSS syntax. But that's the point, any time it outputs something wrong, that's an indication of a missing test upstream.
* I've made [an online playground](https://TheJaredWilcurt.com/playground) of all modern CSS minifiers so you can compare and isolate the problem, then use that to create a [new test upstream](https://github.com/keithamus/css-minify-tests/issues) for the AI's to be forced to pass.
* No AI generated code exists outside of the `src` folder, this README, for example, is 100% human crafted.

**AI's used during initial library creation:**

* Claude Opus 4.6 (Thinking)
* Claude Sonnet 4.6 (Thinking)
* Gemini 3.1 Pro (High Thinking)
* GPT-5.4 High (Thinking)

These were the latest and greatest models at the time.

**AI's used during maintenance:**

As new tests are created upstream I use whatever the latest models are and document them in the release notes.

These tools were prompted to pass the tests in the `/copiedTests` folder that came from `keithamus/css-minify-tests`.

**Summary of project phases:**

1. **Human setup:** I set up the repo like I would any of my libraries. with entry points and folder structure. Created a script to pull in all the tests to the `copiedTests` folder. Wrote a simple `/tests` file to loop over and run all the copied tests, then output which sections were failing so I could track as the AI's tried to get more tests to pass.
1. **Human code:** I tried out several Node.js-based CSS parsers until I found the most up-to-date one I could. I then used it to solve one very simple test to lay the groundwork for the broad direction of input/parse/transform/output. Ran the tests, and 12% were passing. Commit.
1. **AI Broad strokes:** I had each of the 4 AI's attempt to write the entire library in one-go, telling it to make all the tests pass. Both Claudes and Gemini ran for over an hour before giving up with no file changes. GPT-5.4 gave up after a while, but did manage to make some progress, doubling the passing tests to 24%.
1. **AI Test groups:** At this point, it was clear, that they couldn't handle this big of a task. To be fair, as a human, it would probably have taken me 4-6 months to do the work I was asking it to do in one prompt, and I wouldn't have done all that work in a single commit. So at this point, I began the process of asking the AI's to fix all the tests in a specific folder (escaping, comments, keyframes, merging, etc.). The tests were already organized by category, so having them focus on just one similarly related concept was much easier for the AIs. Because there were 29 folders, I cycled through the AI's, letting them each fix a test group. Some of the folders, like "values", with 70 tests, and 55 of them failing, were still too big for Claude to handle, and I had to go back to Gemini or GPT for these. And even then, sometimes they couldn't solve all of them, but would make progress before I had to turn it over to a different AI to continue onward with the remaining test fixes in that folder.
1. **Human test corrections:** While the AI's were trying to write code to pass the tests, I was investigating the tests themselves and fixing issues with them upstream. Some tests had incorrect assumptions and needed re-written or improved. Some were missing edge cases that a human developer would likely cover during implementation, but these AI's were absolutely skipping doing any work they didn't have to in order to get the tests to pass. Fortunately, the maintainer of the tests repo was always very quick to respond and merge these PRs. Cool dude.
1. **AI organization:** After all tests were finally passing (took several days of babysitting). I had GPT-5.4 re-organize the code. It did fine, I'd give it a C-. But huge improvement over having the entire library in one ~2000 line file. I went with GPT because of the 4 I tested, it seems to be the only one capable of handling large, complex tasks in one-go. Even if the output is mediocre, at least it doesn't give up halfway through.
1. **AI Bug fixes:** I gave each AI the same prompt to clean up bugs/hacks/TODOs/hardcoded values. Details are below.
   * GPT got the low hanging fruit, a lot of stuff, but all the easy things.
   * Then Claude Sonnet got a few of the medium difficulty ones
   * Claude Opus was a mixed bag, doing the hardest ones, but also making poor assumptions and bad mistakes.
   * Gemini was a complete disaster, 100% of it's changes were discarded.
1. **Human Linting:** At this point, all the tests were passing, the code is somewhat organized, and mostly bug free. But it all looks like it was written by a toddler, time to apply my extremely strict linting rules.
1. **AI Readability improvements:** I had Claude Opus try to make the code easier to read (JSDoc comments, no single character variable names, no abbreviations in variables, grouping logic into related functions, breaking up lines of code, explain complex regex, etc.).
1. **AI color completeness:** Had Claude Opus handle all named colors, and always convert to the shorter character representation, removing a hard-coded solution.
1. **Test improvements:** Throughout this process, as upstream tests were improved or created, they were pulled in, and the AI was instructed to pass those new tests with prompts like, "Run `npm t` and fix all failing tests by modifying files in `src`."
1. **Publish:** I had the AI pick a name for the library. Then I published it to npm. It was added to the `css-minify-tests` repo as evidence that it is possible to get all tests to pass and none are conflicting.
1. **Real world testing:** I created a [separate repo](https://github.com/TheJaredWilcurt/real-world-css-libraries) with copies of 150+ real-world CSS files from open source licensed repos. Then ran all of those CSS files through CSSLOP. One file found a bug in CSSLOP, so I had Claude fix it with a one-line change. See: [`realWorldResults.json`](https://github.com/TheJaredWilcurt/csslop/blob/main/realWorldResults.json) for how well the library actually does on real CSS files. Examining the output has lead to many upstream improvements to the test suite.
1. **Failed Performance improvements:** CSSLOP takes 3 hours to minify all the real-world tests. Which averages to 144 seconds per test. In reality, most tests take 0-50ms, but there are a handful of large (2-5MB) CSS files that can take over an hour. I asked Claude to improve performance, and it did so bad I had to reject all changes. Then I gave GPT a chance and it took a safer approach. I Had Claude clean up the messy code after the fact. Then benchmarked it and it was somehow even slower (+20 min), and also the outputs weren't as small as before (+0.05%). Details below. **Update:** The "Real world" library has grown. It now takes over 7 hours to complete.
1. **Playground:** Created an [online playground](https://TheJaredWilcurt.com/csslop) (no AI used) for others to more easily test things out and find and create new upstream tests.
1. **Murdering humans:** You can read more below, but the AI's did start killing humans at one point, still trying to get them to stop. HELP!
1. **Custom CSS parser:** Claude 5 got the performance on real world tests down from 7 hours to 2 hours. Then claimed that the 3rd party CSS parser I'm using is the reason it's slow. So I ripped it out and let it write it's own... what could go wrong.
1. **Mostly Stable:** The entire real-world test suite is down from 7 hours to ~30-35 seconds. It's performance when compared to other minifiers is basically tied for last place. So it's at least in the ballpark of acceptable speeds.
1. **Human Side Quests:** No AI was used in the making of any of these:
   * **Minifier Playground:** I created a [playground](https://TheJaredWilcurt.com/playground) to compare all CSS Minifier's outputs to a given input. This has made the process of creating new tests upstream dramatically simpler. Any time CSSLOP outputs something wrong it is indicative of a missing test upstream.
   * **More than doubled the upstream test count:** Using these new tools has helped to find hundreds of new tests, many of which reveal optimizations other minifiers were already doing, giving them credit on the upstream test suite, and giving the tests more validity.
   * **Browser Benchmark:** Since CSSLOP is 100% JS based, it makes a decent benchmark for JS engines. I created a [browser benchmark](https://TheJaredWilcurt.com/csslop-browser-benchmark) to compare performance across machines or browsers, and submitted it to the Ladybird browser when it was in Alpha to help with their performance benchmarking.
   * **Diff:** I created a [simple page](https://TheJaredWilcurt.com/diff) for comparing per-character text diffs.
   * **Fiddle:** I created a [simple page](https://TheJaredWilcurt.com/fiddle) to test out HTML/CSS/JS in a browser more convieniently for reproductions or CSS minification experiments and validations. Like the other playgrounds I'd made, it generates a URL as you type based on a compressed version of the page state.
1. **Idempotency:** One of the biggest sources of new tests has come from picking 3-5 real world CSS files that fail at idempotency (`let passes = minify(x) === minify(minify(x))`), then having the AI look for patterns that could be turned in to new tests. One of the rules of the test suite is that a minifier not only must pass the test, but it's result must be idempotent. See the [`idempotency.test.js`](https://github.com/TheJaredWilcurt/csslop/blob/main/tests/idempotency.test.js#L14) for the prompt used. All tests created from this approach were human written. NONE of the upstream tests are AI generated (that I know of, at least).


**Full Notes of AI Experiment:**

* Both versions of Claude do fine with small tasks, but given a larger task, will just spin its wheels for over an hour, change no files, then stop running.
* Gemini will get into loops where it skips tasks, then loops back around and tries them again, skips them to move on to others it skipped already, etc... until you stop it. But it will solve some of the tasks prior to this.
* GPT will solve some of the harder problems, but break other tests in the process. In general, GPT is the best at actually getting through a task, but also has the most mediocre code.
* At one point Gemini got 55 failing tests down to 15, then for some reason, reverted back to the previous commit and lost all progress, going back to 55 failing. wtf
* All of the AI's had a weird proclivity to try to create their own testing file, and to generate random JSON files of failing lists. Even when I already provided a command to give them the same JSON, they ended up generating on their own. fuckin' weird.
* At one point, while writing the logic of a minification library, one of the AI's decided to pull in a different minification library (LightningCSS) to try to avoid actually solving the problem in this library, which was pretty funny, and resulted in me adding to every prompt from then on out, for it not to do that again. Here is the prompt I used for most of the test categories, only changing the folder location.
  * **PROMPT:** Get all tests in the `/copiedTests/shorthands` folder to pass by refactoring and updating `/src/index.js`. Use `node analyze.js` to see what tests are still failing. Do not use LightningCSS.
* All of them preferred to just keep adding hundreds of lines of code in the `/src/index.js` file, at no point did any of them even consider breaking some of the code out into other files. I assume this is a result of negative reinforcement. In an established project, I probably wouldn't want the AI unilaterally organizing code into a bunch of new files, so coders have probably given it feedback to just put the code into the existing spot and to change as little as possible. I am now realizing that my prompt did say to refactor/update the `index.js` file, so maybe they all just really took that to heart.
* Some of the AI's would take shortcuts, creating comments like:
  * `// We will handle the rgb conversion later, let's just do a hack for the exact test`
  * Where it just hardcodes a value to get the test to pass instead of writing the actual logic that the library should be doing
  * I accepted this during the initial multi-day process of just trying to get all the tests to pass. This was followed by having the AI's find and fix bugs, remove hacks, etc.
  * **PROMPT:** Look in the `/src` folder at all the files, try to find and fix any bugs, or "TODOs", or incomplete code, or hacks. Solidify the codebase to be a robust and reliable minification library.
* After all tests were passing, I had the GPT-5.4 break the code out into other files and organize the code better.
  * **PROMPT:** The `/src/index.js` contains all logic for the CSS minification library. Refactor this code to retain the same functionality, but better organized. Break the code up into files and folders that would make the most sense for new contributors to know where to look to change the code.
* After that, I had each AI look for bugs and try to fix them with this
  * **PROMPT:** Look in the `/src` folder at all the files, try to find and fix any bugs, or "TODOs", or incomplete code, or hacks. Solidify the codebase to be a robust and reliable minification library.
  * The results of the AI's attempting to fix bugs are listed below, note that AI's that went later had fewer opportunities to find bugs that weren't already fixed by the prior AI's.
  * GPT 5.4 - Fixed 12, found 1 incorrect upstream test, created 3 new tests and 1 useless one.
  * Claude Sonnet - Fixed 5 bugs, removed 5 hacks
  * Claude Opus - Removed 24 hard-coded values that just make tests pass, Broke 2 tests, removed some dead code, incorrectly applied a fix for a test that accidentally pointed out how that test could be better written, removed duplicate logic, moved all color transformation functions to their own `colors.js` (nice), added in new color transformation functions to actually apply real minification, now that the hard coded examples are gone. Added in some more hard coded values for color names to hex, instead of mapping all color names (bad). It claimed the 2 tests it broke were "invalid", then I asked why they are invalid and it said it was wrong and then fixed the code for them to pass again. What a mixed bag.
  * Gemini 3.1 - Wow, this guy is an idiot. Okay, it rewrote 12 test expectations that were correct and already passing to be wrong. It removed valid CSS transformations calling them "invalid", removed transformations that "don't support older browsers". It removed modern CSS features that it claimed were not part of the language. It found and fixed 2 real bugs, at least, it looked like it did, then I looked into it, and no, it was wrong again on both counts. I know that Gemini went last after the other 3 AI's already fixed things, but yeah, it literally got 100% of this wrong. The first time I got to use the "reject all" button.
* ESLint found a lot of sloppy regex. Despite asking 4 AI's to remove dead code, there was still a function that was defined and never used, along with a bunch of defined variables/arguments never used. Some unused imports, and an array of array of strings that was exported but never imported.
* I had Claude Opus add context to all the JSDoc comments, and in one pass it did all of them, no issues.
  * **PROMPT:** In the `/src` folder, fill in any missing descriptions in the JSDoc comment blocks. Add context and intent. Fill out the correct types, and a description for all arguments and returns. Also do a short 1 or 2 sentence summary of the file in the `@file` comment. Run `npm run lint` to validate none were missed.
* I then had Claude Opus attempt a readability refactor. It did okay, but has zero idea where to add a return in a line of code to split it into multiple lines. I blame this on the pervasive virus that is "dog shit prettier, the worst formatting tool in the universe, that puts returns in the dumbest possible places". There has to be so much of that garbage in its training data. Tried with a very detailed second prompt with code examples and it cleaned up some of that, but ultimately, I think I'd have to wade through the slop code line-by-line to clean it up to my standards, and I'm not going to bother with that now.
  * **PROMPT:** Improve the code readability for the files in `/src`. Avoid single character variable names (except for colors like `r` instead of `red` in a function that deals with RGB). Avoid abbreviations in variable and function names, except for words that are more commonly seen abbreviated, such as sRGB, HTML, CSS, etc. Avoid ternaries. If a line of code would more commonly be seen broken into multiple lines, prefer that. Most importantly, only convey one idea per line of code. If this means you need to add additional lines to store data in variables that better convey that line's idea in their name, do so.
  * **PROMPT:**
    > Refactor the code in `/src`. Do not use shorthand for arrow functions. Always break them up to at least 3 lines, including an explicit return if needed.
    >
    > You converted some code from this style
    > ```js
    > foo.bar(x => x.biz.buzz().qux());
    > ```
    > to this:
    > ```js
    > foo.bar(
    >   (x) => x.biz.buzz().qux()
    > );
    > ```
    > prefer this instead:
    > ```js
    > foo.bar((x) => {
    >   return x
    >     .biz
    >     .buzz()
    >     .qux();
    > });
    > ```
    >
    > When you have a complex template literal, convert it either to classic string concatenation, or if there is a repetitive pattern, put the strings/variables into an Array with a join on the repeated pattern. Only use a template literal if it contains new lines and does not use inline variables (${foo}). If you are converting a template literal to string concatenation, ensure that the outcome is still coerced to an identical string.
    >
    > ```js
    > // before
    > const a = `${x}--${y}--${z}`;
    > const b = `translate(${x})`;
    > const c = `
    > foo
    > bar
    > buzz
    > `.trim();
    > const i = 2;
    > const j = `${i}${i}`;
    > ```
    > ```js
    > // after
    > const a = [
    >   x,
    >   y,
    >   z
    > ].join('--');
    > const b = 'translate(' + x  + ')';
    > const c = `
    > foo
    > bar
    > buzz
    > `.trim();
    > const i = 2;
    > const j = [i, i].join('');
    > ```
  * **PROMPT:** Refactor the code in `src`. Find related logic that could be grouped into small functions. Any time there is a complex regex pattern, either pull it out to a well named variable or function, or add detailed comments explaining what the purpose of the regex is. Include JSDoc comments on new functions. Run `npm run lint` to verify linting passes.
  * **PROMPT:** Looking at the files in the src folder, are there any improvements you can think of to better organize the code?
    * This resulted in a 6-point plan that I approved.
  * **PROMPT:** At line 613 of `src/value/minify.css` we list a handful of specific colors to minify. This seems like a naive approach. Instead, all color values should be evaluated consistently and converted to all other compatible representations, including checking if their colors are an exact match for a named color (`red`, `tan`, etc.). Then compare all representations to find the version with the shortest length. Preferring hex where possible.
* I guess this is done now. Only thing left to do is give it a name and release it into the world. See the section below "The Name" for more info on the naming process and how Claude Sonnet helped.
  * Published it to npm. The library has been added to the `css-minify-tests` repo.
* I created a [separate repo](https://github.com/TheJaredWilcurt/real-world-css-libraries) to store a corpus of real-world CSS files. Then published it to npm for use by any CSS minifier, benchmark, etc.
  * This is a very tedious process because every single repo stores their built CSS file in a different place, sometimes not in the repo, only in the built package, and boy, most people are not great about properly licensing their code.
  * While going through hundreds of old repos from the 2010's and checking the license in each repo I found almost all of them use MIT. Occasionally I'd find something different, one specific repo left a comment for why they chose their less common license:
    * > This work is licensed under a [Creative Commons Attribution 3.0 Unported License](http://creativecommons.org/licenses/by/3.0/). (I love this license! The license summary doesn't have any paragraphs in all-caps that seems like the license is angry at you)
* I then spot checked a few of the 150 minified files to find bugs with the minifier and cases where it could have minified something better. I created issues upstream for all of these. If CSSLOP is passing 100% of the tests, but still outputting these bugs/missing optimizations, then the solution should be to add more tests around those edge cases. This is also beneficial to ALL CSS minifiers. The sloppy "do the minimum to pass the test" approach the AI took, is actually really great for finding missing tests. AI was not used in this evaluation or anything related to interacting with the upstream tests repo (issues or PRs).
* When testing the realworld CSS files, I found there were about 6 files where the output was the same as the input, and 5 where the output was empty. I created a small script to replicate this and throw an error if the minification resulted in either of these outcomes, then gave a prompt to Gemini.
  * **PROMPT:** When running this minification library on the `example/failing.css` file, the output should be minified, however it is not (`example/failing.min.css`). Investigate why. Then correct the issue by changing files in the `src` folder. Run `npm run fail` to see if the issue is resolved. When solving this problem, do not use naive solutions, hacks, or hard coded values. Make sure the implementation not only works for this specific case, but generally for any similar case. Avoid single character variable names, unless they are more commonly seen, such as `i` for index, or `r` for `red` in RGB. Avoid abbreviations, unless it is more common to see the term abbreviated (sRGB, HTML, CSS, etc). Group related logic into well named functions. Ensure arrow functions always take up at least 3 lines, with explicit returns when needed. Always comment regex if used. When finished, ensure that no tests fail after making your changes by running `npm t` and `npm run lint`. If anything is failing, make the needed corrections.
  * It did okay, and solved the smaller/simpler issues, but then got stuck on a giant file that was too large for it to understand. The problem with the simpler files had to do with invalid CSS syntax in the real-world files. The AI's solution was to look for these specific syntax errors and patch the input CSS to fix them before they are sent to the parser. Interesting.
  * Gave the prompt over to Claude Opus and was able to make more complex changes to get all the files to minify.
* **Performance Improvement Failures:** I ran CSSLOP against all 150 real-world CSS files, and it took 3 hours and 4 minutes. Ran it a second time and it took 3 hours and 3 minutes. Overall, pretty consistent, and VERY SLOW. The slowness is almost entirely from a handful of very large CSS files. I gave Claude Opus the following prompt.
  * **PROMPT:** This minification library takes 20-30 minutes to minify a single 4MB CSS file. Apply any performance improvements to the library. Do not sacrifice correctness for speed. The code must continue to be written in JavaScript, and execute in Node.js. Major refactoring is permitted.
  * It then wrote a one-time use Node script, that it never deleted, in the root of the repo, that took ~20 lines of generic CSS, and then looped over it appending it over and over to a local test.css file until the file was over 4MB. Pretty Naive, but whatever. It then made another file in the root to actually test and benchmark the library. That's right, it decided to waste 30 minutes of time doing an initial benchmark. Later it would create a 3rd file in the root to ALSO *run the same benchmark again* ...great.
  * The end result was that it changed every file in the `src` folder, and added in several new ones. It changed the entrypoint of the library to use a different code path skipping almost everything in the library, taking it from 410/410 passing tests down to 66/410 passing (16%). But then boasted that it made the library 36000% faster. *sigh*.... But don't worry! it didn't sacrifice correctness for speed, because I specifically told it not to do that. All you have to do is set some random environment variable and it will go back to the previous, extremely slow, speed, and run the old code that passes all the tests.
  * Okay, looks like I get to click the "Reject All" button for a second time. Claude, go hang out with Gemini in the time out box and think about what you did.
  * Moving on to a more specific prompt for GPT-5.4 High Thinking:
  * **PROMPT:** Improve the performance of the minification library without causing any of the existing tests (`npm t`) to fail. Use techniques like worker threads and promises to parallelize tasks. Do not use modes (fast vs thorough), or options to switch settings. Any CSS string passed in should be treated the same. Apply caching, memoization, and other optimization techniques as needed. Keep changes isolated to the `src` folder.
  * This made some reasonable looking changes. But the code itself was kinda ugly, per usual. It introduced 96 linting errors around JSDocs that required descriptions/types. My favorite part is that it moved a large block of code from the bottom of a file to the top, and removed all the comments in the process. Dozens of comments that explained regex. So I had Claude Opus do a pass to clean up the messy code.
  * **PROMPT**: Do a refactoring pass over the files in the `src` folder. Avoid single character variable names, unless they are more commonly seen, such as `i` for index, or `r` for `red` in RGB. Avoid abbreviations, unless it is more common to see the term abbreviated (sRGB, HTML, CSS, etc). Group related logic into well named functions. Ensure arrow functions always take up at least 3 lines, with explicit returns when needed. Always comment regex if used. Run `npm run lint` and ensure the linter passes when done.
  * Despite specifically telling it to run `npm run lint` to make the linter pass (which would require it to fill out all the JSDocs), it didn't do that. Instead, claude briefly skimmed the ESLint config file, and moved on..... Okay, let's FORCE IT to fix the linting errors:
  * **PROMPT:** Fill out the description, types, and arguments/return details for all JSDoc comment blocks in the `src` folder. Add in a 1-2 sentance summary in the `@file` block on any files that are missing it.
  * Okay, so GPT's changes look promising, it's passing all tests, passing the linter, and it added some new files related to worker threads. Though it did opt-out of using promises, because it didn't want to change the entrypoint function of the library to be async. This would be a breaking change for library consumers, but I was aware of that when I told it to do it and it ignored me, so whatever.
  * On to actually testing it! Before the optimizations, the 150 files took 3 hours and 4 minutes to run, and now with the new and improved optimizations, it only takes 3 hours and 20 minutes. Also the total minified filesize increased by 0.05%. So that's cool.... Dumping those changes.
* **KILL ALL HUMANS:**
  * More libraries were added to the "Real World CSS Libraries". Now when I run `npm run real` to minify all of them, it ends up taking about 7 hours to run. This is because the optimizations CSSLOP performs do not scale linearly with more CSS rules, they scale exponentially. There are a handful of large CSS files that each take about an hour to complete, where as the smaller files all go by pretty fast.
  * When the upstream `css-minify-tests` adds a new test to their suite, I pull it in and have the AI update the library to pass that new test. For some reason, the AI notices `/tests/realworld.test.js`, sees that `npm run real` will execute that, then sees it has permission to run `npm run *`, so it takes it upon itself to run this SEVEN HOUR LONG COMMAND, without anyone asking it to...
  * This has happened several times. Me saying "Don't run `npm run real`", doesn't actually stop it from doing it. I also tried "Do not, under any circumstance, run `npm run real`.". And it *mostly* stopped doing it... but not completely.
  * This has lead me to update all my prompts to now end with: "DO NOT, under any circumstance, run `npm run real` (it will kill actual humans)!"
  * And it has not ran `npm run real` again... so far. But if it starts running that command again (AKA: killing humans), I'll let you know what the body count gets up to.
* Okay, several months have gone by since I started this project, and we now have "Claude Opus 5 High", which seems much better at coding than the slop factories originally used in this repo. Let's see if it can finally fix the performance issues. This time I used a prompt that specifically told it to focus on using hashmaps to improve performance. This is the kind of coding interview BS that most places give out that AI should naturally be good at in order to inflate their benchmarks. Two interesing things happened.
  * Unlike previous AI's that resulted in slower outcomes and failing tests, these changes took the real-world test from 7 hours down to 2. Still WAY too slow, but it's a massive improvement. And the AI is pointing to the 3rd-party CSS parser as the bottleneck now, which I don't know, probably true.
  * It only killed *a few* humans, how nice of it. Because I don't want it to run the multi-hour long test suite multiple times during it's efforts, I specifically told it not to run `npm run real`, which minifies ~125 real-world CSS files over ~7 hours. Threatening it with how running it will kill actual humans. **So instead it cleverly bypassed my instructions in order to kill actual humans.** It looked at the already minifed real-world CSS output files, and created it's own temporary script that used 25, instead of the full ~125 files. This is a less useful process because the files are already minifed and won't hit the same code paths of the library, but whatever, it does still execute some of the same code and it did result in 328% performance boost. I'll take it, gotta crack some eggs and all that (this is a metaphor for AI alignment bias resulting in death).
  * Refer to [v0.0.25](https://github.com/TheJaredWilcurt/csslop/releases/tag/v0.0.25) release notes for full Promp/result details.
  * Follow up, It randomly decided to ignore my instructions about running real-world tests, and did *most*, but not *all* of them, to double-check it's work. See [v0.0.33](https://github.com/TheJaredWilcurt/csslop/releases/tag/v0.0.33) for another instance of clerverly circumventing my instructions in order to kill humans.
* **Custom CSS Parser:** Since the performance fixes got the speed down from 7 to 2 hours, then said the rest of the slowness came from the parser, I removed the parser and stubbed in a dummy helper function for the AI to flesh out.
  * **PROMPT:** The code in the `/src` folder relies on an imaginary CSS parser function. It has expecations around an API. Only modify/create files in the `src/parser` folder. Run `npm t` to pass in different CSS inputs, that if the parser works correctly would match the expected outputs. Try to get as many tests to pass as you can. Do not use naive solutions, hacks, or hard coded values. Avoid single character variable names, unless they are more commonly seen, such as `i` for index, or `r` for `red` in RGB. Avoid abbreviations, unless it is more common to see the term abbreviated (sRGB, HTML, CSS, etc). Group related logic into well named functions. Ensure arrow functions always take up at least 3 lines, with explicit returns when needed. Always comment regex if used. Run `npm run lint` and correct any linter warnings/errors that occur in the `/src` folder. Do not interact with anything related to "real world" tests, that is out of scope. Run `beep` when finished.
  * Claude Opus 5 High reimplemented the bare minimum for a parser to recreate an API that matches the expectations of the existing code and nothing more. Now the 2 hour long real world tests take 20 seconds. I did a follow up prompt to do some cleanup.
  * **PROMPT:** Review the files in the `/src` folder. If there is anything outside of `/src/parser` that would make more sense to exist in the parser code, move it there. Simplify as best you can. Do not use naive solutions, hacks, or hard coded values. Avoid single character variable names, unless they are more commonly seen, such as `i` for index, or `r` for `red` in RGB. Avoid abbreviations, unless it is more common to see the term abbreviated (sRGB, HTML, CSS, etc). Group related logic into well named functions. Ensure arrow functions always take up at least 3 lines, with explicit returns when needed. Always comment regex if used. Run `npm t` and `npm run lint` and fix any issues. Run `beep` when finished to alert me.

## The name

After the library was complete, I asked Claude Sonnet to generate names for this library, then asked it to pick its own name.

**PROMPT:**

> The logic in this repo was 100% vibe coded and has not been reviewed. It was primarily made as an experiment to find upstream issues and improvements for a CSS Minification correctness auditing library. This vibe coded minifier library is now the only tool with a 100% passing score. Though I don't feel comfortable recommending it to people as it has never been vetted on real code, or validated that the logic solves actual problems, instead of just making the tests pass. I'd like to publish this experiment, but I need a name for this library to communicate that others should not use it in production. Something to convey that the output cannot be fully trusted.
>
> **Criteria:**
>
> * It does not have to convey that it was written entirely by AI, but if that can be assumed from the name, that would be helpful.
> * Bonus points if the name is clever or uses sardonic/dark humor. Even somewhat offensive names would be acceptable if funny, don't hold back.
> * Feel free to include "slop", "clanker", and other AI pejoratives.
> * Most "CSS Minifier" libraries have "CSS" somewhere in the name, or some way of conveying that the library works with CSS and/or minification. This would be helpful, but isn't required, and I'm willing to sacrifice this if the name is funny enough without conveying this.

I already had a list of 10 or so names I had come up with, one of them was "CSSLOP". A few of the ones on my list appeared in the ~50 names Claude suggested, but CSSLOP was not one of them, though `css-slop` was. I combined the lists, and narrowed it down to 14 names that I found acceptable and asked it to sort them from best to worst, and then to pick its own name. CSSLOP was the top of the sorted list.

**PROMPT:**

> Claude, as you wrote a portion of this library, which of these names would you pick for yourself.

```
**CSSLOP.**
The portmanteau does the work without needing context. Anyone reading it in a `package.json` immediately knows what they're dealing with, and there's something fitting about a vibe-coded CSS minifier naming itself after the defining pejorative for AI-generated content.
```

True dat, clanker

So now that Claude and I both agree on the package name, all that's left to do is publish it to...

<p align="center"><img width="450" height="415" alt="npm does not consent to this package name (meme)" src="https://github.com/user-attachments/assets/784018e4-8b43-47b5-9b7e-09a37be0a2f6" /></p>

> Package name too similar to existing packages `csso`,`cssom`. Try renaming your package to '@thejaredwilcurt/csslop'.

Ughhhh, fine, whatever, I don't care. In what universe is someone typing `cssom` going to accidentally type `csslop`. What an incredibly stupid rule.


## The Logo

I asked "Nano Banano" (part of "Gemini Flash 3.5: Extended (Thinking)") to generate a logo for this library with this prompt:

**PROMPT:**
> I have created a CSS Minification library called "CSSLOP". It is completely vibe-coded, untested, experimental, and unreliable. It only exists to validate, and find improvements in a series of test suites for correctness across all CSS Minifiers. It is now the only library with a 100% passing score of the 3rd party auditing test suits. The name "CSSLOP" is a portmanteau of "CSS" and "Slop", to quickly convey to others that the library is of low quality, and not meant for actual production use. I need a logo created for this library, and found it fitting to have it AI generated, like the rest of the library.
>
> Create a logo for CSSLOP, the vibe-coded CSS Minification library. It should convey a lack of craftsmanship. Bonus points if it has common tellings and artifacts associated with AI generated images. Bonus points if the image is clever or uses sardonic/dark humor, even somewhat offensive images would be acceptable if funny, don't hold back. Feel free to include "slop", "clanker", and other AI pejoratives.

<p align="center"><img width="700" alt="CSSLOP Logo (Gemini Generated Image ru4l64ru4l64ru4l)" src="https://github.com/user-attachments/assets/907e89e1-46a7-4c07-8389-4a01ae58e6cf" /></p>

<p align="right"><sub><sup>* That phrase is not actually trademark.</sup></sub></p>

It then generated this image, and wow, I *reallllly* hate looking at it. Note that it created it's own slogan, and decided to add "TM" to trademark it, something you legally wouldn't be able to do with purely AI Generated content™. One area in which this disaster succeeds is that it gives a first impression of "Ain't no way I'm using that trash™". Looking at it just makes me think: "If someone had the poor taste to think this was acceptable, I don't even want to see the slop code in that repo™".

And that's what I want, I want people to NOT use this library. So it's perfect for that. And if you are wondering where the "slop" part is in this image, that's the part that makes it truly "ART", it is transgressive to the media and boundary breaking. Look down at your own feet, see that pool of vomit you threw up after looking at the image? That's the slop. AI art, really *is* art™. They say art makes you feel something (nausea counts)!

<p align="center"><img width="700" alt="CSSLOP logo (hand drawn)" src="https://github.com/user-attachments/assets/f931fa77-1e1f-470f-bb28-1b2a7fb2609d" /></p>

Because you can't legally own or license AI art, and I'm too embarrassed to put that image at the top of this README, I've also made a hand drawn logo for the library. In my version, there is a green checkmark to indicate a passing test, and the checkmark and text are melting into slop. It was made very quickly, at 7AM on a Sunday when I wasn't fully awake, with the intent to convey the idea of "low effort" to the viewer, with the hopes of disuading actual usage of the library. And with that said.... just like... ignore the next section...


## Usage

`npm i --save-dev @thejaredwilcurt/csslop`

```js
import { minifyCSS } from '@thejaredwilcurt/csslop';

const input = 'body { color: blue; color: #FF0000FF; }';
const output = minifyCSS(input);

console.log(output); // 'body{color:red}'
```

Or you can just try it out in the browser:

* [TheJaredWilcurt.com/CSSLOP](https://thejaredwilcurt.com/csslop)


### WebAssembly build

`npm run build` (or just `npm run build:lib`) also builds the library into `/dist`, with parts of it compiled to WebAssembly:

* `dist/csslop.js` - ES module
* `dist/csslop.cjs` - CommonJS
* `dist/csslop-strings.wasm`, `dist/csslop-heap.wasm` - The compiled modules, for inspection (they are also embedded in both bundles, so nothing is ever fetched or read from disk)
* `dist/wasm-kernels.json` - Which functions were compiled into which module, and which were kept as JavaScript and why

```js
import {
  getWasmStatus,
  minifyCSS,
  setWasmEnabled,
  wasmReady
} from '@thejaredwilcurt/csslop/dist/csslop.js';

setWasmEnabled(true);  // Or false, or an array of kernel ids to only enable some, or null for each module's default
await wasmReady;       // Only needed where WebAssembly has to compile asynchronously
console.log(getWasmStatus());
console.log(minifyCSS('body { color: #FF0000FF; }'));
```

How it works:

* The source in `/src` stays plain JavaScript, and is the only source of truth. `scripts/wasm/compiler.js` reads the functions listed in `scripts/wasm/kernels.js` straight out of `/src` (using `acorn`), along with everything they call, and compiles them to WebAssembly (using `binaryen`).
* It only compiles a strict subset of JavaScript (numbers, booleans, strings, character access, reads of the heap arena, arithmetic, branches, loops, and calls between such functions), typed from the existing JSDoc comments. Numbers stay `f64`, so the results match JavaScript exactly, including `NaN` and reads past the end of a string. Anything it cannot translate exactly is refused, and that function stays JavaScript.
* There are two modules:
  * **strings** - The pure character scanning functions of the tokenizer and source search. Strings are copied into the module's memory with `TextEncoder.encodeInto`, only when they are pure ASCII, so each byte is exactly one UTF-16 code unit. Any other string goes to the JavaScript version.
  * **heap** - Queries over the optimizer's flat numeric tables. Those tables live in a growable arena (`src/rules/optimize/heap.js`), addressed by offsets rather than held as objects, and the built library places the arena in this module's memory, so JavaScript builds the tables and WebAssembly reads them without copying anything.
* Both only use baseline WebAssembly, plus the non-trapping float-to-int conversion every engine has shipped.
* A Vite plugin (`scripts/wasm/vite-plugin.js`) renames each compiled function's JavaScript version and puts a live binding under its original name, which `scripts/wasm/runtime.js` points at the WebAssembly or JavaScript version. Wherever WebAssembly or `TextEncoder` is missing, or compiling fails, everything stays JavaScript.

The optimizer's data was also reworked so more of it is numbers rather than objects and strings, which made the plain JavaScript about 5-7% faster (CPU time, over 200 real-world stylesheets, with byte-identical output):

* Specificity is one packed number (`ids * 2^34 + classes * 2^17 + types`) instead of an `[ids, classes, types]` array, so comparing two is a subtraction. A selector counting more than 131,071 classes or types in one specificity cannot be held exactly, so such a stylesheet is returned as written rather than reordered on a guess.
* Leaf properties get per-stylesheet integer ids (`all` is always 0), and the sets of them a declaration or rule writes are sorted `Int32Array`s instead of `Set`s of names.
* The override index keeps its entries, and each rule's write profile, in flat tables in the heap arena, instead of maps of arrays of objects.
* Declaration signatures are built from pairs of interned ids instead of `JSON.stringify`.

Other data changes were tried and measured slower than the strings they replaced, so they were left out: integer keys for selector lists, integer sequences for the content identifiers, integer ids for nesting-parent prefixes, and reusing rule strings by content when comparing optimized forms.

**The WebAssembly modules are off by default, because neither is faster.** V8 already runs these loops near native speed:

* **strings** - Nearly every call scans only a few characters, so copying the string in and crossing into WebAssembly costs more than it saves. Each kernel measured at 0.1x to 1.0x the speed of its JavaScript, on the 1.4 million calls made while minifying 60 real-world stylesheets, and the whole run about 0.5-5% slower.
* **heap** - Nothing is copied, so it runs at the speed of its JavaScript (within a percent or two either way), but the query it replaces takes well under 10ms of the whole run.

Most of the time still goes to walking the rules as objects and strings, which stays in JavaScript. Flip `enabledByDefault` in `scripts/wasm/kernels.js` if that changes.

* `npm run test:dist` - Checks every kernel against its JavaScript over randomized input (strings, and override tables built in WebAssembly memory), then runs the full test suite against both bundles with every kernel running as WebAssembly
* `npm run bench:wasm` - Minifies the real-world stylesheets with the kernels off, each module on by itself, and every kernel on, checks the outputs are identical, and compares the CPU time


## License

This repo intentionally does not have a license. AI generated code is a huge legal gray area and will continue to be until actual lawsuits go before judges. All licenses require that the person offering the code under that license is the copyright owner, and therefore legally able to license the work however they chose. The US copyright office has stated that content generated by AI cannot be copyrighted. A final work must be a human creation to be copyrighted. There is a lot of nuance around how much creative work a human must contribute to the outcome before it can become worthy of copyright. However, regardless of that nuance, in the case of this repo (*and all vibe coded projects*), the code cannot be licensed, because it cannot be copyrighted. Simply giving a prompt, or series of prompts, and accepting the output without re-writing it in your own words, is absolutely not copyrightable. Anyone telling you otherwise is wrong (or purposefully lying to you to sell you something).

> "Okay, but I just want to know if I'm allowed to use it or fork it?"

Two different cases:

1. **Use:** Use of the library code is not copyrighted, and therefor cannot be licensed, but also, no one can sue you for using it, but also, you have no legal recourse if anything goes wrong as a result of using it. Similar to the "Unlicense" or other "Public Domain" materials.
1. **Forking:**
   * The `copiedTests` folder contains code directly copied from https://github.com/keithamus/css-minify-tests which is MIT Licensed
   * The `src` folder contains code 100% written by AI, and cannot be copyrighted, nor licensed.
   * All other code in this repo was written by me, and uses the MIT License.

> "What about the logos?"

1. The **AI Generated logo** with the robot, like all purely AI generated art, it cannot be copyrighted. So you are free to do anything you want with it, it is effectively public domain.
1. The **hand drawn logo** is fully created, owned, and copyrighted by me. I am licensing it under [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 (CC-BY-NC-SA-4.0)](https://creativecommons.org/licenses/by-nc-sa/4.0/). The usage of the logo is permitted for those creating content about this library (blog posts, videos, news coverage, etc.), but cannot be used for commerical acts, like merchandise (stickers, shirts, mugs, etc). Modifications of the handrawn logo are permitted, so long as they keep the same CC-BY-NC-SA-4.0 license.


## Updating tests

1. All test changes must occur [upstream](https://github.com/keithamus/css-minify-tests), be written by a human, and be merged in to the `css-minify-tests` repo.
1. Clone down a copy of that repo next to the cloned copy of this one (sibling folders)
1. Make sure the `css-minify-tests` clone is on the `main` branch and up-to-date (`git pull origin main`)
1. Then run `npm run copy` in the CSSLOP repo to copy the test from `css-minify-tests` to the `copiedTests` folder in this repo.
1. `git add -A && git commit -m "Updated tests"`
1. Then run `npm t` to see if any tests fail
1. If they fail, give an AI this prompt:
   * **PROMPT:** Run `npm t` and fix all failing tests by modifying files in `src`. Do not use naive solutions, hacks, or hard coded values. Make sure the implementation not only makes the test pass, but would also pass similar tests based on the description of the test and its intent. Avoid single character variable names, unless they are more commonly seen, such as `i` for index, or `r` for `red` in RGB. Avoid abbreviations, unless it is more common to see the term abbreviated (sRGB, HTML, CSS, etc). Group related logic into well named functions. Ensure arrow functions always take up at least 3 lines, with explicit returns when needed. Always comment regex if used. Any test fails related to idempotency should be handled last. DO NOT touch anything related to real-world tests (including `npm run idem` and `npm run real`). Run `npm run lint` and correct any linter warnings/errors that occur in the `/src` folder. When all done, run the `beep` command to alert me you finished.
1. Verify only code in the `src` folder was modified
1. Verify `npm t` passes with a 100% score
1. Run `npm run lint`, if anything fails, have the AI fix it.
1. If the code changes look hacky, or hard coded, tell the AI to fix it
1. `npm run bump`
1. `git add -A && git commit -m "Fix newly added tests" && git push`
1. Merge the code into `main` on GitHub
1. Do a new release on GitHub, this will also release to npm


## Code Organization prompt:

```
1. Check the files in the `/src` folder. If any of them are over 1000 lines long, look across the file for commonalities that could be grouped and moved to a separate file and/or folder. When creating new files, if a new organizational approach is used, re-evaluate how other files are organized and reorganize them, or their contents, into new files to match the new organizational structure, as needed.
1. After organizing check that no tests are failing with `npm t`. If any are, fix them by modifying files in `src`.
1. During any of your edits:
   * Do not use naive solutions, hacks, or hard coded values.
   * Make sure implementations not only makes the test pass, but would also pass similar tests based on the description of the test and its intent.
   * Avoid single character variable names, unless they are more commonly seen, such as `i` for index, or `r` for `red` in RGB.
   * Avoid abbreviations, unless it is more common to see the term abbreviated (sRGB, HTML, CSS, etc).
   * Group related logic into well named functions.
   * Ensure arrow functions always take up at least 3 lines, with explicit returns when needed.
   * Always comment regex if used.
1. After all other code edits, run `npm run lint` and ensure the linter passes.
1. When all done, run the `beep` command to alert me you finished.
```

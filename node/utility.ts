/**
 * Randomize the order of elements and return new array
 * Fisher-Yates (aka Knuth) Shuffle
 * https://stackoverflow.com/a/2450976/5017391
 * @param arr
 */
export function randomizeArray<T>(arr: readonly T[], currentIndex?: number): T[] {

  currentIndex = currentIndex ? currentIndex : 0;

  const newArray = [...arr];

  // While there remain elements to shuffle...
  while (currentIndex !== arr.length) {
    // Pick a remaining element...
    const randomIndex = currentIndex + Math.floor(Math.random() * (arr.length - currentIndex));

    // And swap it with the current element.
    const temporaryValue = newArray[currentIndex];
    newArray[currentIndex] = newArray[randomIndex];
    newArray[randomIndex] = temporaryValue;

    currentIndex += 1;
  }

  return newArray;
}

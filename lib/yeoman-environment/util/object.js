/**
 * The properties of an object present in it (own or inherited), like lodash `pick`.
 */
export const pick = (object, keys) => Object.fromEntries(object ? keys.filter(key => key in object).map(key => [key, object[key]]) : []);
/**
 * Assign to the target the properties of the sources it has as undefined, the first source first, like lodash
 * `defaults`.
 */
export const defaults = (target, ...sources) => {
    for (const source of sources) {
        if (!source)
            continue;
        for (const key in source) {
            if (target[key] === undefined) {
                target[key] = source[key];
            }
        }
    }
    return target;
};

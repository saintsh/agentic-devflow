package dev.amw.counter;

final class Counter {
    private int count;

    Counter(int initial) {
        count = initial;
    }

    void increment() {
        count++;
    }

    String label() {
        return count == 1 ? "1 tap" : count + " taps";
    }

    int value() {
        return count;
    }
}
